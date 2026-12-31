// While somebody is signed in: asks how the account's keys stand, and tells the
// writer what became of a recovery key they saved. Loads on demand.
import { useEffect, useRef, useState } from "react";
import { toldNotice } from "../../platform/account/keys";
import { watchKeys } from "../../platform/account/watch";
import { focusAccountButton } from "./focus";
import { AlreadySetUp, FirstKeyWorks } from "./notices";
import { setStanding, useWho, wasToldOfWaiting } from "./who";

export default function Watch() {
  useEffect(() => watchKeys(setStanding), []);
  const who = useWho();
  const [works, setWorks] = useState(false);
  const before = useRef<typeof who>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = who;
    if (!who) return;
    // It waited before this page was opened: that was told then.
    if (!was && who.waiting) wasToldOfWaiting.current = true;
    if (was?.waiting !== "first" || who.waiting) return;
    // It may also be gone, because another device made the keys.
    const taken = who.taken && who.keys === was.keys;
    if (who.device === was.device && taken && wasToldOfWaiting.current)
      setWorks(true);
    wasToldOfWaiting.current = false;
  }, [who]);

  const [read, setRead] = useState(false);
  const refused = who?.notice === "refused" && !read;
  useEffect(() => {
    if (who?.notice !== "refused") setRead(false);
  }, [who?.notice]);
  const calm = useCalm(works || refused);
  if (!calm) return null;
  if (refused)
    return (
      <AlreadySetUp
        unasked
        close={() => {
          setRead(true);
          void toldNotice("refused");
          focusAccountButton();
        }}
      />
    );
  return (
    <FirstKeyWorks
      unasked
      close={() => {
        setWorks(false);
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
