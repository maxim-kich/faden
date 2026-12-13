// Settings → Storage and backup: saving, backups and storage at a glance. Each
// row is a label and one value or control; a line of help shows only when
// something needs the writer's attention. Works offline and Install app
// describe the app, not the writing: they are in About (AppSection).
import { useAutomaticBackupProblem } from "../storage/automaticBackups";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Panel, PanelFooter } from "../Panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  KEEP_VERSIONS_DAYS,
  RETENTION_DAYS,
  cleanUpHistory,
  historySize,
  validKeepDays,
} from "../history";
import {
  RESTORE_COPIES_CHANGED,
  type RestoreCopyInfo,
} from "../historyStorage";
import type { WritingDoc } from "../types";
import { install, production, useOffline } from "../offline/offline";
import {
  askToKeep,
  formatAgo,
  formatBytes,
  isSafari,
  measureSpace,
  spaceShown,
  useStorageStatus,
  type SpaceUsed,
} from "../storage/storageStatus";
import { flagOn } from "../flags";
import { SettingsSection } from "./SettingsLayout";

/** A backup older than this, or none, earns a reminder. */
const BACKUP_REMINDER = 30 * 24 * 60 * 60 * 1000;

function Row({
  label,
  value,
  help,
  warn = false,
  children,
}: {
  label: string;
  value?: ReactNode;
  /** One line, shown only when something needs attention. */
  help?: ReactNode;
  warn?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="grid gap-1.5 px-4 py-3" data-row={label}>
      <div className="flex min-h-8 items-center justify-between gap-4">
        <span className="row-label text-sm text-foreground">{label}</span>
        <span
          className={cn(
            "settings-value flex shrink-0 items-center gap-3 text-sm tabular-nums",
            warn ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {value}
        </span>
      </div>
      {children}
      {help && (
        <p
          className={cn(
            "text-xs leading-relaxed",
            warn ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {help}
        </p>
      )}
    </div>
  );
}

/** Re-renders every half minute, so "2 minutes ago" stays true. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** What the version history cleanup needs from the app. */
export type HistoryCleanup = {
  docs: WritingDoc[];
  /** "Keep automatic versions", in days; missing means 30. */
  keepDays?: number;
  onKeepVersions: (days: number) => void;
  onRemoveOldVersions: (days: number, docId?: string) => void;
  onBackup: () => void;
};

export function StorageSection({
  desktop,
  ...history
}: { desktop: boolean } & HistoryCleanup) {
  // Open from its row, or from Space used's "Remove old versions".
  const [filesOpen, setFilesOpen] = useState(false);
  const historyBytes = history.docs.reduce(
    (n, d) => n + historySize(d.revisions),
    0,
  );
  const stone = flagOn("stone");
  return (
    <SettingsSection title="Storage">
      <HistoryRow
        history={history}
        total={historyBytes}
        open={filesOpen}
        onToggle={() => setFilesOpen((v) => !v)}
      />
      {!stone && <KeepVersionsRow history={history} />}
      {!desktop && (
        <SpaceRow
          historyBytes={historyBytes}
          onRemoveOldVersions={() => setFilesOpen(true)}
        />
      )}
      {/* The new look keeps how long versions stay under the space they
          take. */}
      {stone && <KeepVersionsRow history={history} />}
      {!desktop && <ProtectedRow />}
    </SettingsSection>
  );
}

/** A disclosure arrow for details. */
function DetailsButton({
  open,
  onToggle,
  label = "details",
}: {
  open: boolean;
  onToggle: () => void;
  /** What it shows, for its name: "Show details". */
  label?: string;
}) {
  const name = `${open ? "Hide" : "Show"} ${label}`;
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-expanded={open}
      aria-label={name}
      title={name}
      onClick={onToggle}
    >
      <ChevronRight
        className={cn(
          "transition-transform motion-reduce:transition-none",
          open && "rotate-90",
        )}
      />
    </Button>
  );
}

/**
 * Faden's own space, as an amount. The browser's limit, often most of the
 * disk, shows with a bar only once at least half of it is used.
 */
function SpaceRow({
  historyBytes,
  onRemoveOldVersions,
}: {
  /** Version history's size, the same figure its own row shows. */
  historyBytes: number;
  onRemoveOldVersions: () => void;
}) {
  const [space, setSpace] = useState<SpaceUsed | "error" | null>(null);
  const [open, setOpen] = useState(false);
  const { savedAt } = useStorageStatus();
  useEffect(() => {
    let current = true;
    measureSpace().then(
      (measured) => current && setSpace(measured),
      () => current && setSpace("error"),
    );
    return () => {
      current = false;
    };
    // Measured again after each save while Settings is open.
  }, [savedAt]);
  if (space === null) return <Row label="Space used" value="…" />;
  if (space === "error") return <Row label="Space used" value="Unknown" />;
  const parts: [string, number][] = [
    ["Writing", space.writing],
    ["Version history", historyBytes],
    ["Safety copies", space.restoreCopies],
    ["Offline app", space.offlineApp],
  ];
  const { total, share, nearlyFull } = spaceShown({
    ...space,
    history: historyBytes,
  });
  return (
    <Row
      label="Space used"
      value={
        <>
          {share === null
            ? formatBytes(total)
            : `${formatBytes(total)} of ${formatBytes(space.quota!)}`}
          <DetailsButton open={open} onToggle={() => setOpen((v) => !v)} />
        </>
      }
      warn={nearlyFull}
      help={
        nearlyFull ? (
          <>
            Almost full.{" "}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={onRemoveOldVersions}
            >
              Remove old versions
            </button>
            , or delete files you no longer need.
          </>
        ) : undefined
      }
    >
      {share !== null && (
        <div
          className="h-1 overflow-hidden rounded-full bg-muted"
          role="meter"
          aria-label="Space used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
        >
          <div
            className={cn(
              "h-full rounded-full",
              nearlyFull ? "bg-destructive" : "bg-primary",
            )}
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
      {open && (
        <dl className="grid gap-1 pt-1 text-xs text-muted-foreground">
          {parts.map(([label, size]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt>{label}</dt>
              <dd className="tabular-nums">{formatBytes(size)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Row>
  );
}

const path = (d: WritingDoc) => (d.folder ? `${d.folder}/${d.title}` : d.title);
const AGE_LABEL: Record<number, string> = {
  1: "1 day",
  7: "7 days",
  30: "30 days",
  90: "90 days",
  365: "1 year",
};
const plural = (n: number, one: string) =>
  `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
/** The largest histories shown before "Show all". */
const FILES_SHOWN = 5;

/** Version history's size; its arrow opens the files and their cleanup. */
function HistoryRow({
  history,
  total,
  open,
  onToggle,
}: {
  history: HistoryCleanup;
  total: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <Row
      label="Version history"
      value={
        <>
          {formatBytes(total)}
          <DetailsButton
            open={open}
            label="version history by file"
            onToggle={onToggle}
          />
        </>
      }
    >
      {open && (
        <div className="text-xs text-muted-foreground">
          <HistoryFiles history={history} />
        </div>
      )}
    </Row>
  );
}

/**
 * Each file's version history, largest first, with a cleanup for that
 * file and one for all files.
 */
function HistoryFiles({ history }: { history: HistoryCleanup }) {
  const [all, setAll] = useState(false);
  const [cleaning, setCleaning] = useState<WritingDoc | "all" | null>(null);
  const files = history.docs
    .map((d) => ({ doc: d, size: historySize(d.revisions) }))
    .filter((f) => f.size > 0)
    .sort((a, b) => b.size - a.size);
  if (!files.length) return <p>No earlier versions yet.</p>;
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  return (
    <>
      <ul className="grid gap-0.5" aria-label="Version history by file">
        {shown.map(({ doc, size }) => (
          <li
            key={doc.id}
            className="flex items-center justify-between gap-3"
            data-history-file={path(doc)}
          >
            <span className="min-w-0 truncate" title={path(doc)}>
              {path(doc)}
            </span>
            <span className="flex shrink-0 items-center gap-1 tabular-nums">
              {formatBytes(size)}
              <Button
                variant="ghost"
                size="xs"
                aria-label={`Clean up “${path(doc)}”`}
                onClick={() => setCleaning(doc)}
              >
                {flagOn("stone") ? "Clean up" : "Clean up…"}
              </Button>
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap justify-between gap-1 pt-1">
        {files.length > FILES_SHOWN ? (
          <Button variant="ghost" size="xs" onClick={() => setAll((v) => !v)}>
            {all ? "Show fewer" : `Show all ${files.length}`}
          </Button>
        ) : (
          <span />
        )}
        {files.length > 1 && (
          <Button variant="ghost" size="xs" onClick={() => setCleaning("all")}>
            {flagOn("stone") ? "Clean up all files" : "Clean up all files…"}
          </Button>
        )}
      </div>
      {cleaning && (
        <CleanupDialog
          history={history}
          doc={cleaning === "all" ? undefined : cleaning}
          onClose={() => setCleaning(null)}
        />
      )}
    </>
  );
}

function KeepVersionsRow({ history }: { history: HistoryCleanup }) {
  const keep = validKeepDays(history.keepDays) ?? RETENTION_DAYS;
  const [asking, setAsking] = useState<number | null>(null);
  return (
    <Row
      label="Keep automatic versions"
      value={
        <Select
          value={String(keep)}
          onValueChange={(value) => {
            const days = Number(value);
            // A shorter period removes versions at once: ask first.
            if (
              days < keep &&
              cleanUpHistory({ docs: history.docs }, days).removed
            )
              setAsking(days);
            else history.onKeepVersions(days);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-28"
            aria-label="Keep automatic versions"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KEEP_VERSIONS_DAYS.map((days) => (
              <SelectItem key={days} value={String(days)}>
                {AGE_LABEL[days]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    >
      {asking !== null && (
        <CleanupDialog
          history={history}
          keepFor={asking}
          onClose={() => setAsking(null)}
        />
      )}
    </Row>
  );
}

/**
 * Confirms removing automatic versions: older than a chosen age, for one
 * file (`doc`) or all, or older than a new, shorter "Keep automatic
 * versions" period (`keepFor`). Shows what it frees, and offers a backup
 * first, since removed versions can't be brought back.
 */
function CleanupDialog({
  history,
  doc,
  keepFor,
  onClose,
}: {
  history: HistoryCleanup;
  doc?: WritingDoc;
  keepFor?: number;
  onClose: () => void;
}) {
  const keep = validKeepDays(history.keepDays) ?? RETENTION_DAYS;
  // Ages shorter than the kept period; older versions are gone already.
  const ages = [1, 7, 30, 90].filter((days) => days < keep);
  const [age, setAge] = useState(() =>
    ages.includes(7) ? 7 : ages[ages.length - 1],
  );
  const [backedUp, setBackedUp] = useState(false);
  const days = keepFor ?? age;
  const { removed, freed } = cleanUpHistory(
    { docs: history.docs },
    days,
    doc?.id,
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Panel
        title={
          keepFor
            ? `Keep automatic versions for ${AGE_LABEL[keepFor]}?`
            : "Remove old versions"
        }
        subtitle={keepFor || !doc ? "All files" : path(doc)}
      >
        <div className="panel-body">
          <div className="grid divide-y rounded-lg border text-sm">
            {!keepFor && (
              <div className="flex items-center justify-between gap-4 px-3 py-2">
                <span>Older than</span>
                <Select
                  value={String(age)}
                  onValueChange={(value) => setAge(Number(value))}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-28"
                    aria-label="Older than"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ages.map((days) => (
                      <SelectItem key={days} value={String(days)}>
                        {AGE_LABEL[days]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div
              className="flex items-center justify-between gap-4 px-3 py-2"
              data-row="Frees"
            >
              <span>Frees</span>
              <span className="text-muted-foreground tabular-nums">
                {!removed ? (
                  "Nothing to remove"
                ) : flagOn("stone") ? (
                  <span className="flex flex-col items-end">
                    <span>{formatBytes(freed)}</span>
                    <span>{plural(removed, "version")}</span>
                  </span>
                ) : (
                  `${formatBytes(freed)} · ${plural(removed, "version")}`
                )}
              </span>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Named versions and each file’s newest version stay. This can’t be
            undone.
          </p>
        </div>
        <PanelFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={backedUp}
            onClick={() => {
              history.onBackup();
              setBackedUp(true);
            }}
          >
            {backedUp ? "Backed up" : "Back up first"}
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            data-confirm
            disabled={!keepFor && !removed}
            onClick={() => {
              if (keepFor) history.onKeepVersions(keepFor);
              else history.onRemoveOldVersions(age, doc?.id);
              onClose();
            }}
          >
            {keepFor ? `Keep ${AGE_LABEL[keepFor]}` : "Remove"}
          </Button>
        </PanelFooter>
      </Panel>
    </Dialog>
  );
}

/**
 * Safari deletes a site's storage after seven days of use without a visit,
 * unless it is added to the Home Screen or Dock, which keeps its own
 * storage apart from Safari's. Persistent storage is exempt from eviction.
 */
const SAFARI_WARNING =
  "Safari may delete writing here after 7 days without a visit. Back up, then add Faden to the Home Screen or Dock and restore the backup there.";

function ProtectedRow() {
  const { keeping } = useStorageStatus();
  const { installed } = useOffline();
  const [asking, setAsking] = useState(false);
  const safari = isSafari() && !installed && keeping !== "persisted";
  if (keeping === "unknown") return null;
  if (keeping === "unsupported")
    return safari ? (
      <Row label="Protected from cleanup" value="No" help={SAFARI_WARNING} />
    ) : null;
  const ask = (label: string) => (
    <Button
      variant="outline"
      size="sm"
      disabled={asking}
      onClick={async () => {
        setAsking(true);
        await askToKeep();
        setAsking(false);
      }}
    >
      {label}
    </Button>
  );
  // Protected: nothing to say or do.
  if (keeping === "persisted") return null;
  return keeping === "declined" ? (
    <Row
      label="Protected from cleanup"
      value={ask("Try again")}
      help={
        safari
          ? SAFARI_WARNING
          : installed
            ? "The browser said no. Back up now and then."
            : "The browser said no. Installing Faden usually changes that; until then, back up now and then."
      }
    />
  ) : (
    <Row
      label="Protected from cleanup"
      value={ask("Protect")}
      help={safari ? SAFARI_WARNING : undefined}
    />
  );
}

/** About → App, in the browser: whether it works offline, and Install. */
export function AppSection({ title = "App" }: { title?: string }) {
  const offline = useOffline();
  return (
    <SettingsSection title={title}>
      <Row
        label="Works offline"
        value={
          !production
            ? "Off in development"
            : !offline.supported
              ? "Not in this browser"
              : offline.ready
                ? "Ready"
                : "Not yet"
        }
      />
      {offline.install && (
        <Row
          label="Install app"
          value={
            <Button variant="outline" size="sm" onClick={install}>
              Install
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}

export function BackupSection({
  onBackup,
  onRestore,
  listRestoreCopies,
  onDownloadRestoreCopy,
  onRestoreCopy,
  desktop,
}: {
  onBackup: () => void;
  onRestore: () => void;
  listRestoreCopies: () => Promise<RestoreCopyInfo[]>;
  onDownloadRestoreCopy: (copy: RestoreCopyInfo) => void;
  onRestoreCopy: (copy: RestoreCopyInfo) => void;
  desktop: boolean;
}) {
  const { backedUpAt, savedAt, saveError } = useStorageStatus();
  const autoBackupError = useAutomaticBackupProblem();
  const now = useNow();
  const stale = !backedUpAt || now - backedUpAt > BACKUP_REMINDER;
  const where = desktop ? "On this computer" : "In this browser";
  const stone = flagOn("stone");
  return (
    <SettingsSection title="Backup">
      {saveError ? (
        <Row label="Saved" value="Not saved" warn help={saveError} />
      ) : (
        <Row
          label="Saved"
          value={
            !savedAt ? (
              where
            ) : stone && !desktop ? (
              // The new look says only when: the browser is where it
              // always is.
              formatAgo(savedAt, now)
            ) : stone ? (
              // The new look stacks the two, with no dot between them.
              <span className="flex flex-col items-end">
                <span>{where}</span>
                <span>{formatAgo(savedAt, now)}</span>
              </span>
            ) : (
              `${where} · ${formatAgo(savedAt, now)}`
            )
          }
        />
      )}
      <Row
        label="Last backup"
        value={
          <>
            {backedUpAt ? formatAgo(backedUpAt, now) : "Never"}
            <Button variant="outline" size="sm" onClick={onBackup}>
              Back up
            </Button>
          </>
        }
        help={
          stale
            ? desktop
              ? "Your writing is only on this computer. Keep a backup somewhere else."
              : "Your writing is only in this browser. Keep a backup somewhere else."
            : undefined
        }
      />
      {desktop && autoBackupError && (
        <Row
          label="Automatic backup"
          value="Not working"
          warn
          help={`Faden can’t write its automatic backup in its data folder (${autoBackupError}). Your writing is still saved. Back up to keep a copy.`}
        />
      )}
      <Row
        label="Restore from backup"
        value={
          <Button variant="outline" size="sm" onClick={onRestore}>
            {flagOn("stone") ? "Restore" : "Restore…"}
          </Button>
        }
      />
      <RestoreCopies
        list={listRestoreCopies}
        onDownload={onDownloadRestoreCopy}
        onRestore={onRestoreCopy}
      />
    </SettingsSection>
  );
}

/** Safety copies: the writing earlier restores replaced; only when there are. */
function RestoreCopies({
  list,
  onDownload,
  onRestore,
}: {
  list: () => Promise<RestoreCopyInfo[]>;
  onDownload: (copy: RestoreCopyInfo) => void;
  onRestore: (copy: RestoreCopyInfo) => void;
}) {
  const stone = flagOn("stone");
  const [copies, setCopies] = useState<RestoreCopyInfo[] | Error | null>(null);
  useEffect(() => {
    // Reread whenever copies change (a restore's copy is listed once its
    // restored workspace is saved), keeping only the latest read.
    let read = 0;
    const refresh = () => {
      const run = ++read;
      list().then(
        (copies) => run === read && setCopies(copies),
        (e) =>
          run === read &&
          setCopies(e instanceof Error ? e : new Error(String(e))),
      );
    };
    refresh();
    window.addEventListener(RESTORE_COPIES_CHANGED, refresh);
    return () => {
      read = -1;
      window.removeEventListener(RESTORE_COPIES_CHANGED, refresh);
    };
  }, [list]);
  if (copies instanceof Error)
    return (
      <Row
        label="Safety copies"
        value="Couldn’t be read"
        warn
        help={copies.message}
      />
    );
  if (!copies?.length) return null;
  return (
    <Row label="Safety copies">
      <ul className="grid gap-1">
        {copies.map((copy) => {
          const when = formatWhen(copy.savedAt);
          const files =
            copy.titles.length === 1 ? "1 file" : `${copy.titles.length} files`;
          return (
            <li
              key={copy.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
              // The new look gives text buttons no tooltip: the files'
              // names show over the date only.
              title={stone ? undefined : copy.titles.join(", ")}
            >
              {stone ? (
                // The new look keeps the date and the count apart, with no
                // dot between them.
                <span
                  className="flex gap-3 text-xs text-muted-foreground tabular-nums"
                  title={copy.titles.join(", ")}
                >
                  <span>{when}</span>
                  <span>{files}</span>
                </span>
              ) : (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {when} · {files}
                </span>
              )}
              <span className="flex gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Download the copy from ${when}`}
                  onClick={() => onDownload(copy)}
                >
                  Download
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Bring back the copy from ${when}`}
                  onClick={() => onRestore(copy)}
                >
                  Bring back
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </Row>
  );
}

const formatWhen = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? "an unknown date"
    : date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
};
