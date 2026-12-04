import { useEffect, useLayoutEffect, useState } from "react";
import { RefreshCw, WifiOff, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { clearUpdateBlocked, startUpdate, useOffline } from "./offline";
import { usePhone } from "../phoneBars";
import "./offline.css";

export type UpdateProps = {
  /** Whether the newest writing is saved, not just an earlier version. */
  saved: boolean;
  /** Saves the writing; resolves false if it couldn't be saved. */
  prepare: () => Promise<boolean>;
};

/** What the update controls share: whether one is waiting, and moving to it. */
export function useUpdate({ saved, prepare }: UpdateProps) {
  // Kept with the offline state, not here, so a control that appears while
  // an attempt runs (the panel hidden, Settings closed) shows it too.
  const { update, updating, blocked } = useOffline();
  useEffect(() => {
    if (saved) clearUpdateBlocked();
  }, [saved]);
  const run = () => startUpdate(prepare);
  return { update, blocked, busy: updating, run };
}

/**
 * A quiet note that a new version is ready, for when the file panel, with its
 * own update button, is out of view. Nothing reloads until the writer asks,
 * and then only after their writing is saved.
 */
export function UpdateNotice({
  bar = false,
  ...props
}: UpdateProps & {
  /** Whether the formatting bar is shown, which the notice keeps clear of. */
  bar?: boolean;
}) {
  const { update, blocked, busy, run } = useUpdate(props);
  const [dismissed, setDismissed] = useState(false);
  const bottom = useRoomAboveBar(bar && update && !dismissed);
  if (!update || dismissed) return null;
  return (
    <div
      className="update-notice"
      role="status"
      style={bottom === null ? undefined : { bottom }}
    >
      <span className="update-notice-text">
        {blocked ? "Your latest changes aren't saved yet." : "Update available"}
      </span>
      <Button
        size="xs"
        variant="ghost"
        className="update-notice-action"
        disabled={busy}
        onClick={run}
      >
        {blocked ? "Try again" : "Reload"}
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        className="update-notice-dismiss"
        aria-label="Later"
        title="Later"
        onClick={() => setDismissed(true)}
      >
        <X />
      </Button>
    </div>
  );
}

/**
 * On phones the formatting bar sits at the bottom, where the notice goes:
 * how far up to put the notice instead, just above the bar at its height
 * (two rows when it wraps on a narrow screen). Null elsewhere.
 */
function useRoomAboveBar(active: boolean) {
  const phone = usePhone();
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const bar = active && phone && document.querySelector(".formatbar");
    if (!bar) {
      setBottom(null);
      return;
    }
    const measure = () => {
      const box = bar.getBoundingClientRect();
      // Hidden for now (no room for it beside Find): the usual place.
      setBottom(box.height ? Math.max(0, innerHeight - box.top) + 8 : null);
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(bar);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      resized.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [active, phone]);
  return bottom;
}

/**
 * The update button beside Writing statistics at the foot of the file panel,
 * there while a new version waits: an icon with a dot, which can't be
 * dismissed. One click saves the writing and moves to the new version. If
 * the writing can't be saved, a line above the row says so and the button
 * tries again.
 */
export function UpdateButton(props: UpdateProps) {
  const { update, blocked, busy, run } = useUpdate(props);
  if (!update) return null;
  const label = blocked ? "Try the update again" : "Update to the new version";
  return (
    <>
      {blocked && (
        <p className="sidebar-update-note" role="status">
          Your latest changes aren't saved yet.
        </p>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="sidebar-update"
            aria-label={label}
            disabled={busy}
            onClick={run}
          >
            <RefreshCw size={14} aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </>
  );
}

/**
 * Settings → About: Update, above the version number, there while a new
 * version waits. The same as the file panel's button; when the writing
 * can't be saved, a line under it says so and it tries again.
 */
export function SettingsUpdateButton(props: UpdateProps) {
  const { update, blocked, busy, run } = useUpdate(props);
  if (!update) return null;
  return (
    <div className="flex flex-col items-start gap-1 md:items-end">
      <Button variant="outline" size="sm" disabled={busy} onClick={run}>
        <RefreshCw aria-hidden />
        {blocked ? "Try the update again" : "Update to the new version"}
      </Button>
      {blocked && (
        <p className="text-xs text-muted-foreground" role="status">
          Your latest changes aren't saved yet.
        </p>
      )}
    </div>
  );
}

/** Shown beside the word count while the device has no connection. */
export function OfflineBadge() {
  const { online } = useOffline();
  if (online) return null;
  return (
    <span
      className="offline-badge"
      title="No connection. Your writing is saved on this device as usual."
    >
      <WifiOff aria-hidden size={12} />
      Offline
    </span>
  );
}
