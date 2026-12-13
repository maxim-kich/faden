import { cn } from "@/lib/utils";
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
  const { update, updating, blocked, stalled } = useOffline();
  useEffect(() => {
    if (saved) clearUpdateBlocked();
  }, [saved]);
  const run = () => startUpdate(prepare);
  return { update, blocked, stalled, busy: updating, run };
}

/** What the update controls say while an attempt runs, and announce. */
const UPDATING = "Updating…";
/** Why the last attempt stopped, when the writing isn't the reason. */
const STALLED = "The update didn't finish. Try again in a moment.";

/**
 * Announces that an update is under way, whichever control started it and
 * wherever focus is; the controls themselves say it too. Rendered beside the
 * app (main.tsx), and in Settings → About, as an open dialog hides the rest of
 * the page from assistive technology: one of the two is heard at a time.
 * There while a new version waits, so it is in place before an update
 * starts, and not otherwise.
 */
export function UpdateStatus() {
  const { update, updating } = useOffline();
  if (!update) return null;
  return (
    <p className="sr-only" role="status">
      {updating ? UPDATING : ""}
    </p>
  );
}

/**
 * While an update runs, the controls stay readable, as this is progress the
 * writer is meant to see, and can't start a second attempt. They stay
 * focusable, so keyboard focus isn't lost.
 */
function busyProps(busy: boolean, run: () => void) {
  return {
    "aria-disabled": busy || undefined,
    onClick: busy ? undefined : run,
  };
}

/** The update icon, turning while an update runs; still with reduced motion. */
function UpdateIcon({ busy, size }: { busy: boolean; size?: number }) {
  return (
    <RefreshCw
      size={size}
      aria-hidden
      className={busy ? "update-icon-busy" : undefined}
    />
  );
}

/**
 * A quiet note that a new version is ready, for when the file panel, with its
 * own update button, is out of view. Nothing reloads until the writer asks,
 * and then only after their writing is saved.
 */
export function UpdateNotice({
  bar = false,
  close = false,
  ...props
}: UpdateProps & {
  /** Whether the formatting bar is shown, which the notice keeps clear of. */
  bar?: boolean;
  /** The new look: a Close button with a tooltip instead of Later. */
  close?: boolean;
}) {
  const { update, blocked, stalled, busy, run } = useUpdate(props);
  const [dismissed, setDismissed] = useState(false);
  const bottom = useRoomAboveBar(bar && update && !dismissed);
  if (!update || dismissed) return null;
  return (
    <div
      className="update-notice"
      style={bottom === null ? undefined : { bottom }}
    >
      {/* Only the text is announced; progress is UpdateStatus's. */}
      <span className="update-notice-text" role="status">
        {blocked
          ? "Your latest changes aren't saved yet."
          : stalled
            ? "The update didn't finish."
            : "Update available"}
      </span>
      <Button
        size="xs"
        variant="ghost"
        className="update-notice-action"
        {...busyProps(busy, run)}
      >
        {busy && <UpdateIcon busy />}
        {busy ? UPDATING : blocked || stalled ? "Try again" : "Reload"}
      </Button>
      {close ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="icon-xs"
              variant="ghost"
              className="update-notice-dismiss"
              aria-label="Close"
              onClick={() => setDismissed(true)}
            >
              <X />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Close</TooltipContent>
        </Tooltip>
      ) : (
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
      )}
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
export function UpdateButton({
  side,
  className,
  ...props
}: UpdateProps & {
  /** Where its tooltip shows: above, unless a neighbour lies there. */
  side?: "top" | "right";
  className?: string;
}) {
  const { update, blocked, stalled, busy, run } = useUpdate(props);
  if (!update) return null;
  const label = busy
    ? UPDATING
    : blocked || stalled
      ? "Try the update again"
      : "Update to the new version";
  return (
    <>
      {(blocked || stalled) && (
        <p className="sidebar-update-note" role="status">
          {blocked ? "Your latest changes aren't saved yet." : STALLED}
        </p>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("sidebar-update", className)}
            aria-label={label}
            {...busyProps(busy, run)}
          >
            <UpdateIcon busy={busy} size={14} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={side}>{label}</TooltipContent>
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
  const { update, blocked, stalled, busy, run } = useUpdate(props);
  if (!update) return null;
  return (
    <div className="flex flex-col items-start gap-1 md:items-end">
      <UpdateStatus />
      <Button variant="outline" size="sm" {...busyProps(busy, run)}>
        <UpdateIcon busy={busy} />
        {busy
          ? UPDATING
          : blocked || stalled
            ? "Try the update again"
            : "Update to the new version"}
      </Button>
      {(blocked || stalled) && (
        <p className="text-xs text-muted-foreground" role="status">
          {blocked ? "Your latest changes aren't saved yet." : STALLED}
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
