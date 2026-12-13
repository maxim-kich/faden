import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";
import { baseExtensions, ImagePermission } from "./richExtensions";
import { sourceOnlyReason } from "./markdownPolicy";
import {
  changeCounts,
  compareText,
  groupVersions,
  ORIGINAL_ID,
  renameVersion,
  saveNamedVersion,
  versionDate,
} from "./history";
import type { Revision, WritingDoc } from "./types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { flagOn } from "./flags";

/** The new look: every named version keeps its name, and buttons carry no
    trailing "…". */
const stone = flagOn("stone");

export {
  findVersion,
  versionTitle,
  versionFileTitle,
  downloadVersion,
  type Version,
} from "./versions";
import {
  downloadVersion,
  findVersion,
  versionTitle,
  type Version,
} from "./versions";

function NameForm({
  name = "",
  description = "",
  submit,
  onSubmit,
  onCancel,
  hint,
}: {
  name?: string;
  description?: string;
  submit: string;
  onSubmit: (name: string, description: string) => void;
  onCancel: () => void;
  /** A note under the fields, e.g. what a save will capture. */
  hint?: string;
}) {
  const [title, setTitle] = useState(name);
  const [notes, setNotes] = useState(description);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <form
      className="history-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (title.trim()) onSubmit(title, notes);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // Esc leaves the form, not the whole panel.
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <Label className="grid gap-1.5 text-xs">
        Title
        <Input
          ref={input}
          aria-label="Version title"
          placeholder="e.g. Sent to editor"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Label>
      <Label className="grid gap-1.5 text-xs">
        Description (optional)
        <Textarea
          aria-label="Version description"
          placeholder="What changed?"
          rows={2}
          maxLength={500}
          className="min-h-12"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Label>
      {hint && <p className="history-form-hint">{hint}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={!title.trim()}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

export default function HistoryPanel({
  doc,
  file,
  previewId,
  notice,
  showChanges,
  onShowChanges,
  onPreview,
  onClose,
  onRevisions,
  settle,
  onRestore,
  onDuplicate,
  leaving,
}: {
  doc: WritingDoc;
  /** In a Scroll, the file it shows: its path inside the Scroll. */
  file?: string;
  previewId: string | null;
  /** Confirms what just happened (restore, duplicate) to everyone. */
  notice: string;
  /** Mark additions and deletions in a previewed version. */
  showChanges: boolean;
  onShowChanges: (on: boolean) => void;
  onPreview: (id: string | null) => void;
  onClose: () => void;
  onRevisions: (revisions: Revision[]) => void;
  /** The versions that would be kept, after every limit, if stored now. */
  settle: (revisions: Revision[]) => Revision[];
  onRestore: (v: Version) => void;
  onDuplicate: (v: Version) => void;
  /** Closed, and sliding out: nothing in it can be used any more. */
  leaving?: boolean;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  // A version whose name removal would delete it, awaiting confirmation,
  // and why: its age, or a full history.
  const [confirming, setConfirming] = useState<{
    id: string;
    reason: "age" | "space";
  } | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const revisions = doc.revisions || [];
  const items = useMemo(() => groupVersions(revisions), [doc.revisions]);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  // Another file opened under the panel: drop a half-typed name.
  const shownDoc = useRef(doc.id);
  useEffect(() => {
    if (shownDoc.current !== doc.id) {
      setEditing(null);
      setConfirming(null);
    }
    shownDoc.current = doc.id;
  }, [doc.id]);
  const groupKey = (id: string) => {
    const group = items.find(
      (i) => i.kind === "auto" && i.revisions.some((r) => r.id === id),
    );
    return group?.kind === "auto" && group.revisions.length > 1
      ? group.revisions[0].id
      : null;
  };
  // A previewed autosave inside a collapsed run opens its group.
  useEffect(() => {
    const key = previewId && groupKey(previewId);
    if (key) setExpanded((old) => (old.includes(key) ? old : [...old, key]));
  }, [previewId]);
  /** Focus a version's row once it renders, or the heading if it is gone. */
  function focusRow(id: string) {
    requestAnimationFrame(() =>
      (
        panel.current?.querySelector<HTMLElement>(
          `[data-version-id="${CSS.escape(id)}"] .history-row-main`,
        ) || heading.current
      )?.focus(),
    );
  }
  function removeName(id: string) {
    const next = renameVersion(revisions, id, "");
    onRevisions(next);
    setConfirming(null);
    if (next.some((r) => r.id === id)) {
      // It joins the autosaves around it; keep it in view.
      const key = groupVersions(next).find(
        (i) => i.kind === "auto" && i.revisions.some((r) => r.id === id),
      );
      if (key?.kind === "auto" && key.revisions.length > 1) {
        const k = key.revisions[0].id;
        setExpanded((old) => (old.includes(k) ? old : [...old, k]));
      }
      focusRow(id);
    } else requestAnimationFrame(() => heading.current?.focus());
  }
  const original = findVersion(doc, ORIGINAL_ID);
  const previewing = !!previewId;

  function row(v: Version, nested = false) {
    const selected = previewId === v.id;
    const title = versionTitle(v);
    if (editing === v.id)
      return (
        <li key={v.id}>
          <NameForm
            name={v.name}
            description={v.description}
            submit="Save"
            onCancel={() => {
              setEditing(null);
              focusRow(v.id);
            }}
            onSubmit={(name, description) => {
              onRevisions(renameVersion(revisions, v.id, name, description));
              setEditing(null);
              focusRow(v.id);
            }}
          />
        </li>
      );
    if (confirming?.id === v.id)
      return (
        <li
          key={v.id}
          className="history-confirm"
          role="group"
          aria-label={`Remove name: ${title}`}
        >
          <p>
            {confirming.reason === "age"
              ? "This version is older than 30 days. Without a name it is deleted."
              : "Version history is full. Without a name this version is deleted to make room."}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              autoFocus
              onClick={() => {
                setConfirming(null);
                focusRow(v.id);
              }}
            >
              Keep it
            </Button>
            <Button
              variant="destructive"
              size="sm"
              data-confirm
              onClick={() => removeName(v.id)}
            >
              Delete version
            </Button>
          </div>
        </li>
      );
    const same = v.markdown === doc.markdown;
    const actions = (
      <Button
        variant="ghost"
        size="icon-sm"
        className="history-row-menu"
        aria-label={`Version actions: ${title}`}
      >
        <MoreHorizontal size={15} />
      </Button>
    );
    return (
      <li
        key={v.id}
        data-version-id={v.id}
        className={cn(
          "history-row",
          v.name && "named",
          nested && "nested",
          selected && "selected",
        )}
      >
        <button
          type="button"
          className="history-row-main"
          aria-current={selected ? "true" : undefined}
          onClick={() => onPreview(selected ? null : v.id)}
        >
          <span className="history-row-title">{title}</span>
          {(v.name || v.original) && (
            <span className="history-row-meta">
              {v.original
                ? "When this file was first opened in Faden"
                : versionDate(v.at!)}
            </span>
          )}
          {v.description && (
            <span className="history-row-description">{v.description}</span>
          )}
        </button>
        <DropdownMenu modal={false}>
          {stone ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>{actions}</DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Version actions</TooltipContent>
            </Tooltip>
          ) : (
            <DropdownMenuTrigger asChild>{actions}</DropdownMenuTrigger>
          )}
          <DropdownMenuContent align="end" side="bottom">
            {!v.original && (
              <DropdownMenuItem onSelect={() => setEditing(v.id)}>
                {v.name
                  ? stone
                    ? "Edit"
                    : "Rename…"
                  : stone
                    ? "Name this version"
                    : "Name this version…"}
              </DropdownMenuItem>
            )}
            {v.name && !stone && (
              <DropdownMenuItem
                onSelect={() => {
                  const unnamed = renameVersion(revisions, v.id, "");
                  if (!unnamed.some((r) => r.id === v.id))
                    setConfirming({ id: v.id, reason: "age" });
                  else if (!settle(unnamed).some((r) => r.id === v.id))
                    setConfirming({ id: v.id, reason: "space" });
                  else removeName(v.id);
                }}
              >
                Remove name
              </DropdownMenuItem>
            )}
            {!v.original && <DropdownMenuSeparator />}
            <DropdownMenuItem disabled={same} onSelect={() => onRestore(v)}>
              {same ? "Same as current text" : "Restore this version"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onDuplicate(v)}>
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => downloadVersion(doc, v)}>
              Download
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    );
  }

  const close = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Close version history"
      onClick={onClose}
    >
      <X size={16} />
    </Button>
  );
  return (
    <section
      ref={panel}
      className={cn(
        "history-panel",
        previewing && "previewing",
        leaving && "leaving",
      )}
      inert={leaving || undefined}
      role="dialog"
      aria-modal="false"
      aria-labelledby="history-panel-title"
    >
      <header className="history-header">
        <h2 id="history-panel-title" ref={heading} tabIndex={-1}>
          Version history
          {file && (
            <>
              {" "}
              <span className="history-file">{file}</span>
            </>
          )}
        </h2>
        {close}
      </header>
      <p className="history-notice" role="status">
        {notice}
      </p>
      <div className="history-toggle">
        <Label htmlFor="history-show-changes">Show changes</Label>
        <Switch
          id="history-show-changes"
          checked={showChanges}
          onCheckedChange={onShowChanges}
        />
      </div>
      {editing === "new" ? (
        <NameForm
          submit="Save version"
          hint={
            previewing
              ? "Saves the current text, not the version you are viewing."
              : undefined
          }
          onCancel={() => {
            setEditing(null);
            requestAnimationFrame(() => saveButton.current?.focus());
          }}
          onSubmit={(name, description) => {
            const next = saveNamedVersion(doc, name, description);
            onRevisions(next);
            setEditing(null);
            const saved = next.filter((r) => r.name).at(-1);
            if (saved) focusRow(saved.id);
          }}
        />
      ) : (
        <div className="history-save">
          <Button
            ref={saveButton}
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setEditing("new")}
          >
            <Plus size={14} />
            {stone
              ? "Save version"
              : previewing
                ? "Save current text as a version…"
                : "Save version…"}
          </Button>
        </div>
      )}
      {/* The new look names the list above it; the list's own label
          already says so to screen readers. */}
      {stone && (
        <p className="history-label" aria-hidden="true">
          Versions
        </p>
      )}
      <ol className="history-list" aria-label="Versions, newest first">
        <li className={cn("history-row current", !previewId && "selected")}>
          <button
            type="button"
            className="history-row-main"
            aria-current={!previewId ? "true" : undefined}
            onClick={() => onPreview(null)}
          >
            <span className="history-row-title">Current version</span>
            <span className="history-row-meta">
              Edited {lowerDay(versionDate(doc.updated))}
            </span>
          </button>
        </li>
        {items.map((item) => {
          if (item.kind === "named") return row(item.revision);
          if (item.revisions.length === 1) return row(item.revisions[0]);
          const key = item.revisions[0].id;
          const open = expanded.includes(key);
          return (
            <li key={key} className="history-group">
              <Collapsible
                open={open}
                onOpenChange={(next) =>
                  setExpanded((old) =>
                    next ? [...old, key] : old.filter((k) => k !== key),
                  )
                }
              >
                <CollapsibleTrigger className="history-group-trigger">
                  {open ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                  {item.revisions.length} autosaved versions
                </CollapsibleTrigger>
                <CollapsibleContent asChild>
                  <ol>{item.revisions.map((r) => row(r, true))}</ol>
                </CollapsibleContent>
              </Collapsible>
            </li>
          );
        })}
        {original && row(original)}
      </ol>
      {!items.length && !original && (
        <p className="history-empty">
          Faden saves versions as you write. Save a named version to mark a
          draft you want to keep.
        </p>
      )}
    </section>
  );
}
const lowerDay = (date: string) =>
  date.replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());

function RichPreview({ markdown }: { markdown: string }) {
  const [imagesAllowed, setImagesAllowed] = useState(false);
  const editor = useEditor(
    {
      editable: false,
      extensions: baseExtensions(),
      content: markdown,
      contentType: "markdown",
      editorProps: {
        attributes: { "aria-label": "Version text", role: "document" },
        handleDOMEvents: {
          // A preview never follows its links.
          click(_view, event) {
            if ((event.target as Element | null)?.closest?.("a"))
              event.preventDefault();
            return false;
          },
        },
      },
    },
    [markdown],
  );
  return (
    <div className="writing-editor">
      <ImagePermission.Provider
        value={{ all: imagesAllowed, loadAll: () => setImagesAllowed(true) }}
      >
        <EditorContent editor={editor} />
      </ImagePermission.Provider>
    </div>
  );
}

/** The read-only version in the writing area, with its banner. */
export function VersionPreview({
  doc,
  version,
  showChanges,
  onRestore,
  onDuplicate,
  onExit,
}: {
  doc: WritingDoc;
  version: Version;
  /** Set by the switch in the history panel. */
  showChanges: boolean;
  onRestore: (v: Version) => void;
  onDuplicate: (v: Version) => void;
  onExit: () => void;
}) {
  const heading = useRef<HTMLParagraphElement>(null);
  const changes = useRef<HTMLDivElement>(null);
  const same = version.markdown === doc.markdown;
  const comparison = useMemo(
    () =>
      showChanges && !same ? compareText(version.markdown, doc.markdown) : null,
    [showChanges, same, version.markdown, doc.markdown],
  );
  const counts = comparison && changeCounts(comparison.parts);
  const title = versionTitle(version);
  // Keyboard users land on the banner, one Tab from its actions.
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    // In a long text, start at the first change.
    if (comparison)
      changes.current
        ?.querySelector("ins, del")
        ?.scrollIntoView({ block: "center" });
  }, [comparison]);
  const words = (n: number) =>
    `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;
  const back = (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Back to current"
      onClick={onExit}
    >
      <X size={16} />
    </Button>
  );
  return (
    <>
      <div
        className="version-banner"
        role="region"
        aria-label="Version preview"
      >
        <p
          className="version-banner-title"
          ref={heading}
          tabIndex={-1}
          title={title}
        >
          <span>Viewing</span> <strong>{title}</strong>
        </p>
        <div className="version-banner-actions">
          <Button
            variant="ghost"
            size="sm"
            title={stone ? undefined : "Open this version as a new file"}
            onClick={() => onDuplicate(version)}
          >
            Duplicate
          </Button>
          <Button
            size="sm"
            disabled={same}
            title={same && !stone ? "Same as the current text" : undefined}
            onClick={() => onRestore(version)}
          >
            Restore
          </Button>
          {/* The new look's close buttons need no tooltip. */}
          {stone ? (
            back
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>{back}</TooltipTrigger>
              <TooltipContent>Back to current (Esc)</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
      <article
        className="document version-document"
        aria-label={`Version: ${title}`}
      >
        {showChanges && same && (
          <p className="version-legend">
            <span>Same as the current text.</span>
          </p>
        )}
        {comparison ? (
          <>
            <p className="version-legend">
              <span>Since this version:</span>
              <ins>{words(counts!.added)} added</ins>
              <del>{words(counts!.removed)} removed</del>
              {comparison.detail !== "words" && (
                <span>
                  {comparison.detail === "lines"
                    ? "Compared line by line."
                    : "Too different to compare in detail."}
                </span>
              )}
            </p>
            <div className="version-diff" ref={changes}>
              {comparison.parts.map((p, i) =>
                p.added ? (
                  <ins key={i}>
                    <span className="sr-only">Added: </span>
                    {p.value}
                  </ins>
                ) : p.removed ? (
                  <del key={i}>
                    <span className="sr-only">Removed: </span>
                    {p.value}
                  </del>
                ) : (
                  <span key={i}>{p.value}</span>
                ),
              )}
            </div>
          </>
        ) : sourceOnlyReason(version.markdown) ? (
          <pre className="version-diff">{version.markdown}</pre>
        ) : (
          <RichPreview key={version.id} markdown={version.markdown} />
        )}
      </article>
    </>
  );
}
