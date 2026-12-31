// While somebody is signed in: asks how the account's keys stand, and tells the
// writer what became of a recovery key they saved. Loads on demand.
import { useEffect, useRef, useState } from "react";
import type { Notice } from "../../core/account/kept";
import { toldNotice } from "../../platform/account/keys";
import { watchKeys } from "../../platform/account/watch";
import { focusAccountButton } from "./focus";
import { AlreadySetUp, FirstKeyWorks, NewerKey, NewKeyWorks } from "./notices";
import { setStanding, useWho, wasToldOfWaiting } from "./who";

export default function Watch() {
  useEffect(() => watchKeys(setStanding), []);
  const who = useWho();
  const [works, setWorks] = useState<"first" | "new" | null>(null);
  const before = useRef<typeof who>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = who;
    if (!who) return;
    // It waited before this page was opened: that was told then.
    if (!was && who.waiting) wasToldOfWaiting.current = true;
    if (!was?.waiting || who.waiting) return;
    // It may also be gone because another device was first.
    if (who.counts === was.waits && wasToldOfWaiting.current)
      setWorks(was.waiting);
    wasToldOfWaiting.current = false;
  }, [who]);

  const [read, setRead] = useState<Notice | null>(null);
  const notice = who?.notice ?? null;
  useEffect(() => {
    if (!notice) setRead(null);
  }, [notice]);
  const news = notice !== read && notice;
  const calm = useCalm(!!(works || news));
  if (!calm) return null;
  if (news) {
    // Without keys here it was the account's first one that was refused.
    const News = who?.counts ? NewerKey : AlreadySetUp;
    return (
      <News
        unasked
        close={() => {
          setRead(news);
          void toldNotice(news);
          focusAccountButton();
        }}
      />
    );
  }
  const Works = works === "new" ? NewKeyWorks : FirstKeyWorks;
  return (
    <Works
      unasked
      close={() => {
        setWorks(null);
        focusAccountButton();
      }}
    />
  );
}

const PAUSE = 3000;
/** Whether something that isn't urgent may open: not over another window or
 *  menu, and not while the writer is typing. Once it may, it stays. */
function useCalm(wanted: boolean) {
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    if (!wanted) return setCalm(false);
    let last = 0;
    const pressed = () => void (last = Date.now());
    const timer = setInterval(() => {
      const free =
        !document.hidden &&
        Date.now() - last >= PAUSE &&
        !document.querySelector('[role="dialog"], [role="menu"]');
      if (!free) return;
      setCalm(true);
      clearInterval(timer);
    }, 500);
    window.addEventListener("keydown", pressed, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", pressed, true);
    };
  }, [wanted]);
  return calm && wanted;
}
