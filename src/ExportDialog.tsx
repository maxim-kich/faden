// Export: one file or a whole folder as Word, PDF, EPUB, HTML or Markdown.
// Few choices, good defaults; the format code loads only on Export.
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import type { FileSaver } from "./platform/index";
import type { WritingDoc } from "./types";
import {
  buildManuscript,
  defaultTitle,
  imageCounts,
  scopeDocs,
  type ExportFormat,
  type ExportScope,
  type TreeLayout,
} from "./export/manuscript";
import { allFolders, treeChildren } from "./treeOrder";
import { useFolderWords } from "./ui/folderWords";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { Panel, PanelFooter } from "./Panel";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { flagOn } from "./flags";

/** A choice and how many files it holds. The new look sets the count
 *  apart in the muted color, without a dot between them. */
const counted = (name: string, count: string) =>
  flagOn("stone") ? (
    <>
      {name}
      <span className="ml-2 text-muted-foreground">{count}</span>
    </>
  ) : (
    `${name} · ${count}`
  );

const CHOICES: { format: ExportFormat; label: string; detail: string }[] = [
  { format: "docx", label: "Word", detail: ".docx" },
  { format: "pdf", label: "PDF", detail: ".pdf" },
  { format: "epub", label: "EPUB", detail: "e-book" },
  { format: "html", label: "HTML", detail: "web page" },
  { format: "md", label: "Markdown", detail: ".md" },
];
const ABOUT: Record<ExportFormat, string> = {
  docx: "For editors and agents. Opens in Word, Pages and Google Docs.",
  pdf: "Print-ready pages.",
  epub: "An e-book for Apple Books, Kobo and other readers.",
  html: "One web page that opens in any browser.",
  md: "Plain text, as Faden keeps it.",
};

// Remembered between exports on this device: a convenience only.
// Named before the rename to Faden and kept on purpose: browsers already
// store it. Never rename it; tests/kept-names.test.js pins it.
const KEY = "margin.export";
type Remembered = {
  format: ExportFormat;
  author: string;
  chapters: boolean;
  manuscriptFormat: boolean;
};
function remembered(): Remembered {
  const fallback: Remembered = {
    format: "docx",
    author: "",
    chapters: true,
    manuscriptFormat: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    return {
      format: CHOICES.some((c) => c.format === saved.format)
        ? saved.format
        : fallback.format,
      author: typeof saved.author === "string" ? saved.author : "",
      chapters: saved.chapters !== false,
      manuscriptFormat: saved.manuscriptFormat === true,
    };
  } catch {
    return fallback;
  }
}
function remember(value: Remembered) {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* Private window or blocked storage: defaults next time. */
  }
}

const ALL = "\u0000all";
const THIS = "\u0000doc";

export default function ExportDialog({
  onClose,
  scope: initialScope,
  docs,
  layout,
  desktop,
}: {
  /** Closes it, and moves the focus on at once. */
  onClose(): void;
  /** What the dialog was opened for: the current file or a folder. */
  scope: ExportScope;
  docs: WritingDoc[];
  /** The workspace's folders and the writer's order of the tree. */
  layout: TreeLayout;
  desktop?: FileSaver;
}) {
  const ids = useId();
  const words = useFolderWords();
  const start = useMemo(remembered, []);
  const [format, setFormat] = useState<ExportFormat>(start.format);
  const [scope, setScope] = useState<ExportScope>(initialScope);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [author, setAuthor] = useState(start.author);
  const [chapters, setChapters] = useState(start.chapters);
  const [manuscriptFormat, setManuscriptFormat] = useState(
    start.manuscriptFormat,
  );
  // Never remembered: each export asks again before contacting other sites.
  const [remoteImages, setRemoteImages] = useState(false);
  const [busy, setBusy] = useState(false);
  // Only once: an export that ends after its dialog was closed leaves the
  // focus where it is.
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const [error, setError] = useState("");

  const docId = initialScope.kind === "doc" ? initialScope.id : null;
  const currentDoc = docs.find((d) => d.id === docId);
  // Folders in the order the tree lists them.
  const folderList = useMemo(() => {
    const tree = { ...layout, docs };
    const all = allFolders(tree);
    const walk = (parent: string): string[] =>
      treeChildren(tree, parent, all).flatMap((c) =>
        c.kind === "folder" ? [c.path, ...walk(c.path)] : [],
      );
    return walk("");
  }, [layout, docs]);
  const scopeKey =
    scope.kind === "doc" ? THIS : scope.folder === "" ? ALL : scope.folder;
  const title = titles[scopeKey] ?? defaultTitle(docs, scope);
  const count = scopeDocs(docs, layout, scope).length;
  const compiled = scope.kind === "folder";
  const showTitle = !(format === "md" && !compiled);
  const files = (n: number) => (n === 1 ? "1 file" : `${n} files`);
  const pictures = (n: number) => (n === 1 ? "1 picture" : `${n} pictures`);
  const images = useMemo(
    () =>
      imageCounts(
        buildManuscript(docs, layout, scope, {
          title: "",
          author: "",
          chapters: true,
          manuscriptFormat: false,
        }),
      ),
    [docs, layout, scope],
  );
  // The HTML file keeps image addresses as written; the others embed.
  const embeds = format === "docx" || format === "epub" || format === "pdf";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !count) return;
    setBusy(true);
    setError("");
    remember({ format, author, chapters, manuscriptFormat });
    try {
      const { runExport } = await import("./export/run");
      const result = await runExport(
        {
          format,
          scope,
          docs,
          layout,
          options: {
            title,
            author,
            chapters,
            manuscriptFormat,
            remoteImages: embeds && remoteImages,
          },
        },
        desktop,
      );
      if (result.kind !== "cancelled") close();
    } catch (e) {
      setError((e as Error).message || "The export didn’t work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <Panel
        title="Export"
        description="Choose a format and what to include."
        // This comes later, when the focus may have moved on again.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <form className="panel-form" onSubmit={submit}>
          <div className="panel-body">
            <fieldset className="grid gap-2">
              <legend className="mb-2 text-sm font-medium">Format</legend>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                {CHOICES.map((choice) => (
                  <label
                    key={choice.format}
                    className={cn(
                      "flex cursor-pointer flex-col items-center gap-0.5 rounded-md border px-2 py-2.5 text-center motion-safe:transition-colors",
                      "has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50",
                      format === choice.format
                        ? "border-accent-visible bg-accent text-accent-foreground"
                        : "border-border hover:bg-accent/60",
                    )}
                  >
                    <input
                      type="radio"
                      name={`${ids}-format`}
                      value={choice.format}
                      checked={format === choice.format}
                      onChange={() => setFormat(choice.format)}
                      className="sr-only"
                    />
                    <span className="text-sm font-medium">{choice.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {choice.detail}
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {format === "pdf" && !desktop
                  ? "Opens the print dialog. Choose “Save as PDF” there."
                  : ABOUT[format]}
              </p>
            </fieldset>

            <div className="grid gap-2">
              <Label htmlFor={`${ids}-scope`}>Include</Label>
              <Select
                value={scopeKey}
                onValueChange={(value) =>
                  setScope(
                    value === THIS && docId
                      ? { kind: "doc", id: docId }
                      : { kind: "folder", folder: value === ALL ? "" : value },
                  )
                }
              >
                <SelectTrigger
                  id={`${ids}-scope`}
                  aria-label="Include"
                  className="w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currentDoc && (
                    <SelectItem value={THIS}>
                      This file: {currentDoc.title}
                    </SelectItem>
                  )}
                  {folderList.map((folder) => (
                    <SelectItem key={folder} value={folder}>
                      {counted(
                        folder,
                        files(
                          scopeDocs(docs, layout, { kind: "folder", folder })
                            .length,
                        ),
                      )}
                    </SelectItem>
                  ))}
                  <SelectItem value={ALL}>
                    {counted("All files", files(docs.length))}
                  </SelectItem>
                </SelectContent>
              </Select>
              {compiled && (
                <p className="text-xs text-muted-foreground">
                  {count
                    ? `${files(count)} compiled into one manuscript, in the order of the file list.`
                    : `This ${words.folder} has no files yet.`}
                </p>
              )}
            </div>

            {showTitle && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor={`${ids}-title`}>Title</Label>
                  <Input
                    id={`${ids}-title`}
                    value={title}
                    onChange={(e) =>
                      setTitles({ ...titles, [scopeKey]: e.target.value })
                    }
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor={`${ids}-author`}>Author</Label>
                  <Input
                    id={`${ids}-author`}
                    value={author}
                    placeholder="Your name"
                    autoComplete="name"
                    onChange={(e) => setAuthor(e.target.value)}
                  />
                </div>
              </div>
            )}

            {embeds && (images.web > 0 || images.unsupported > 0) && (
              <div className="grid gap-3">
                {images.web > 0 && (
                  <Option
                    id={`${ids}-web-images`}
                    label="Include web images"
                    hint={`${pictures(images.web)} from the web. Faden downloads ${images.web === 1 ? "it" : "them"} from the ${images.web === 1 ? "site it is" : "sites they are"} on; when off, the description is used instead.`}
                    checked={remoteImages}
                    onChange={setRemoteImages}
                  />
                )}
                {images.unsupported > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {`${pictures(images.unsupported)} can’t be included: Faden can only embed pictures pasted into a document (PNG, JPEG or GIF) or from the web. ${images.unsupported === 1 ? "Its description is" : "Their descriptions are"} used instead.`}
                  </p>
                )}
              </div>
            )}

            {(compiled || format === "docx") && (
              <div className="grid gap-4">
                {compiled && (
                  <Option
                    id={`${ids}-chapters`}
                    label="Each file starts a new chapter"
                    hint={
                      chapters
                        ? "On a new page, headed by the file name unless the file begins with a heading."
                        : "Files run on, with a scene break between them."
                    }
                    checked={chapters}
                    onChange={setChapters}
                  />
                )}
                {format === "docx" && (
                  <Option
                    id={`${ids}-smf`}
                    label="Standard manuscript format"
                    hint="12 pt Times New Roman, double spaced, 1-inch margins, page numbers. What most agents and editors ask for."
                    checked={manuscriptFormat}
                    onChange={setManuscriptFormat}
                  />
                )}
              </div>
            )}

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
          <PanelFooter>
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !count}>
              {busy
                ? "Exporting…"
                : format === "pdf" && !desktop
                  ? "Print…"
                  : "Export"}
            </Button>
          </PanelFooter>
        </form>
      </Panel>
    </Dialog>
  );
}

function Option({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-1">
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={`${id}-hint`}
        className="mt-0.5"
      />
    </div>
  );
}
