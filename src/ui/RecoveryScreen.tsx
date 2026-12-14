import type { ChangeEvent, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { UpdateNotice } from "../offline/OfflineUi";

/** Shown instead of the writing when the workspace can't be loaded. */
export function RecoveryScreen({
  loadError,
  load,
  backupInput,
  restoreBackup,
  downloadSaved,
  saved,
  prepare,
}: {
  loadError: string;
  load: () => void;
  backupInput: RefObject<HTMLInputElement | null>;
  restoreBackup: (event: ChangeEvent<HTMLInputElement>) => void;
  /** Downloads what is saved; it reads storage, which screen code doesn't. */
  downloadSaved: () => void;
  saved: boolean;
  prepare: () => Promise<boolean>;
}) {
  return (
    <main className="recovery">
      <h1>Your writing couldn’t be opened</h1>
      <p role="alert">{loadError}</p>
      {/* The one ink button (controls.css). */}
      <Button variant="ghost" className="recovery-retry" onClick={load}>
        Try again
      </Button>
      <input
        ref={backupInput}
        type="file"
        hidden
        accept=".json"
        onChange={restoreBackup}
      />
      <Button variant="ghost" onClick={() => backupInput.current?.click()}>
        Restore backup
      </Button>
      <Button variant="ghost" onClick={downloadSaved}>
        Download saved workspace
      </Button>
      {/* A waiting version may be the one that can open it. */}
      <UpdateNotice saved={saved} prepare={prepare} />
    </main>
  );
}
