import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { flagOn } from "../flags";
import { Tool } from "./Tool";

/** With the new look, a × that closes has no tooltip: its icon says it. */
const quietClose = flagOn("stone") || undefined;

/** The message above the writing when something went wrong. Which errors
    offer which way out is decided by the caller, which knows the errors. */
export function ErrorBanner({
  ref,
  error,
  saveFailure,
  offerStorage,
  offerReload,
  offerRetry,
  openStorage,
  retrySave,
  dismiss,
}: {
  ref: React.Ref<HTMLDivElement>;
  error: string;
  /** A save's failure that `error` took the place of, shown beside it while
   *  the writing is still unsaved. */
  saveFailure: string;
  /** Shows a button to the storage settings. */
  offerStorage: boolean;
  /** Shows a button that reloads the page. */
  offerReload: boolean;
  /** Shows a button that tries to save again. */
  offerRetry: boolean;
  openStorage: () => void;
  retrySave: () => void;
  dismiss: () => void;
}) {
  return (
    <Alert
      ref={ref}
      variant="destructive"
      className="error-banner flex items-center gap-3"
    >
      <AlertDescription className="flex-1">
        {saveFailure ? (
          <>
            <p>{error}</p>
            <p>{saveFailure}</p>
          </>
        ) : (
          error
        )}
      </AlertDescription>
      {offerStorage && (
        <Button variant="ghost" onClick={openStorage}>
          Storage and backup
        </Button>
      )}
      {offerReload && (
        <Button variant="ghost" onClick={() => location.reload()}>
          Reload
        </Button>
      )}
      {offerRetry && (
        <Button variant="ghost" onClick={retrySave}>
          Retry save
        </Button>
      )}
      <Tool title="Dismiss message" quiet={quietClose} onClick={dismiss}>
        <X size={15} />
      </Tool>
    </Alert>
  );
}

/** The message after a backup was restored, with the way back. */
export function RestoreBanner({
  ref,
  undo,
  dismiss,
}: {
  ref: React.Ref<HTMLDivElement>;
  undo: () => void;
  dismiss: () => void;
}) {
  return (
    <Alert
      ref={ref}
      role="status"
      className="restore-banner flex items-center gap-3"
    >
      <AlertDescription className="flex-1">
        Backup restored. Your previous writing was kept.
      </AlertDescription>
      <Button variant="ghost" onClick={undo}>
        Undo restore
      </Button>
      <Tool
        title="Dismiss restore message"
        quiet={quietClose}
        onClick={dismiss}
      >
        <X size={15} />
      </Tool>
    </Alert>
  );
}
