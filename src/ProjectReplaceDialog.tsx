/**
 * "Replace in all files": search the project, review the matches grouped by
 * file, untick what should stay, confirm, replace. Loaded only when opened.
 */
import { flagOn } from "./flags";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Replace, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/ui/dialog";
import { FindToggles, type ReplaceOptions } from "./FindBar";
import { findPattern, matchContext, replacementFor } from "./replace";
import {
  BEFORE_REPLACE,
  matchKey,
  planReplace,
  searchProject,
  type FileMatches,
  type FilePlan,
  type ReplaceReport,
} from "./projectReplace";
import type { WritingDoc } from "./types";
import { Panel, PanelFooter, PANEL_FIELD } from "./Panel";
import { cn } from "@/lib/utils";
import "./projectReplace.css";

/** Rows drawn at first; more on request, so huge result lists stay quick. */
const ROWS = 300;
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;
const summary = (matches: number, files: number) =>
  `${plural(matches, "match", "matches")} in ${plural(files, "file")}`;

function FileCheckbox({
  checked,
  partial,
  ...props
}: { checked: boolean; partial: boolean } & React.ComponentProps<"input">) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial;
  }, [partial]);
  return <input ref={ref} type="checkbox" checked={checked} {...props} />;
}

export default function ProjectReplaceDialog({
  docs,
  initial,
  desktop,
  onClose,
  onOpen,
  onReplace,
}: {
  docs: WritingDoc[];
  initial: ReplaceOptions;
  desktop: boolean;
  /** Closes it, and moves the focus on at once. */
  onClose(): void;
  /** Opens a file at a match. */
  onOpen(id: string, text: string): void;
  onReplace(plans: FilePlan[], description: string): Promise<ReplaceReport>;
}) {
  const [options, setOptions] = useState<ReplaceOptions>(initial);
  const [results, setResults] = useState<FileMatches[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState(ROWS);
  const [step, setStep] = useState<"review" | "confirm" | "working">("review");
  const [report, setReport] = useState<ReplaceReport | null>(null);
  const [error, setError] = useState("");
  const findInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);
  const wentBack = useRef(false);
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    onClose();
  };
  const confirming = step !== "review";
  // The button just used goes away at each step, so focus moves to one of
  // the next step's: the safe one when it asks, or when replacing failed.
  // Changing the search or the matches also leaves the question, but there
  // focus stays where it is.
  useLayoutEffect(() => {
    if (report) doneButton.current?.focus();
    else if (step === "confirm") {
      backButton.current?.focus();
      // With little room, the question may be below the results.
      const box = body.current;
      const message = box?.querySelector('[role="alert"]');
      if (box && message)
        box.scrollTop +=
          message.getBoundingClientRect().top - box.getBoundingClientRect().top;
    } else if (step === "review" && wentBack.current)
      replaceButton.current?.focus();
    wentBack.current = false;
  }, [step, report]);
  const pattern = findPattern(options);
  const invalid = typeof pattern === "string" ? pattern : "";

  // Search again shortly after the search changes. The documents are read
  // once per search: a replace checks each file is still what was searched.
  const docsRef = useRef(docs);
  docsRef.current = docs;
  useEffect(() => {
    setExcluded(new Set());
    setRows(ROWS);
    setStep("review");
    if (!pattern || typeof pattern === "string") {
      setResults(null);
      setSearching(false);
      return;
    }
    const abort = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      searchProject(docsRef.current, pattern, abort.signal).then((found) => {
        if (!found) return;
        setResults(found);
        setSearching(false);
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [options.query, options.matchCase, options.wholeWord, options.regex]);
  useEffect(() => {
    if (step === "confirm") setStep("review");
  }, [options.replacement]);

  const totals = useMemo(() => {
    let matches = 0,
      files = 0,
      chosen = 0,
      chosenFiles = 0,
      crossing = 0;
    for (const file of results || []) {
      matches += file.matches.length;
      files++;
      crossing += file.matches.filter((m) => m.crosses).length;
      const n = file.matches.filter(
        (m) => !m.crosses && !excluded.has(matchKey(file.doc.id, m)),
      ).length;
      chosen += n;
      if (n) chosenFiles++;
    }
    return { matches, files, chosen, chosenFiles, crossing };
  }, [results, excluded]);

  function toggle(keys: string[], include: boolean) {
    setExcluded((old) => {
      const next = new Set(old);
      for (const k of keys) include ? next.delete(k) : next.add(k);
      return next;
    });
    setStep("review");
  }
  async function replace() {
    if (!results) return;
    const plans = planReplace(results, options, excluded);
    setStep("working");
    setError("");
    try {
      const done = await onReplace(
        plans,
        `Text before replacing “${options.query}” with “${options.replacement}” in all files.`,
      );
      setReport(done);
    } catch (e) {
      setError((e as Error).message);
      setStep("confirm");
    }
  }
  const update = (next: Partial<ReplaceOptions>) =>
    setOptions((o) => ({ ...o, ...next }));

  let drawn = 0;
  const status = invalid
    ? invalid
    : !options.query
      ? "Type what to find in every file."
      : searching && !results
        ? "Searching…"
        : !totals.matches
          ? "No matches in your files."
          : (totals.chosen === totals.matches - totals.crossing
              ? summary(totals.matches, totals.files)
              : `${totals.chosen.toLocaleString()} of ${summary(totals.matches, totals.files)} chosen`) +
            (totals.crossing
              ? `. ${totals.crossing === 1 ? "1 match crosses" : `${totals.crossing} matches cross`} formatting, such as part of a bold phrase, and ${totals.crossing === 1 ? "is" : "are"} left for you to change by hand.`
              : "");

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <Panel
        title="Replace in all files"
        hideTitle
        description="Find text in every file, choose the matches to change, and replace them."
        closeButton={false}
        className="project-replace"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (initial.query ? replaceInput : findInput).current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // This comes later, when the focus may have moved on again.
          if (closed.current) event.preventDefault();
        }}
      >
        {report ? (
          <>
            <div className="project-replace-report" role="status">
              {report.files ? (
                <p>
                  Replaced {summary(report.matches, report.files)}. Each file’s
                  earlier text is in its version history as “{BEFORE_REPLACE}”,
                  so you can restore any of them from Version history.
                </p>
              ) : (
                <p>Nothing was replaced.</p>
              )}
              {!!report.saved && (
                <p>
                  {plural(report.saved, "file")} on your computer{" "}
                  {report.saved === 1 ? "was" : "were"} saved too.
                </p>
              )}
              {!!report.unsaved.length && (
                <p>
                  Not saved to your computer yet, because{" "}
                  {report.unsaved.length === 1 ? "it has" : "they have"} other
                  unsaved changes: {report.unsaved.join(", ")}. Open and save{" "}
                  {report.unsaved.length === 1 ? "it" : "them"} when ready.
                </p>
              )}
              {!!report.failed.length && (
                <p className="project-replace-warning">
                  Changed outside Faden, so not saved to your computer (the
                  replacement is kept in Faden):{" "}
                  {report.failed.map((f) => f.title).join(", ")}.
                </p>
              )}
              {!!report.stale.length && (
                <p className="project-replace-warning">
                  Edited since the search, so left unchanged:{" "}
                  {report.stale.join(", ")}.
                </p>
              )}
            </div>
            <PanelFooter>
              <Button ref={doneButton} type="button" size="sm" onClick={close}>
                Done
              </Button>
            </PanelFooter>
          </>
        ) : (
          <>
            <label className="panel-search">
              <Search size={16} aria-hidden />
              <Input
                ref={findInput}
                className={PANEL_FIELD}
                aria-label="Find in all files"
                aria-invalid={!!invalid || undefined}
                placeholder="Find in all files…"
                spellCheck={false}
                value={options.query}
                onChange={(e) => update({ query: e.target.value })}
              />
              <FindToggles options={options} onChange={update} />
            </label>
            <div className="project-replace-body" ref={body}>
              <label className="project-replace-field">
                <Replace size={14} aria-hidden />
                <Input
                  ref={replaceInput}
                  className={cn(PANEL_FIELD, "px-1")}
                  aria-label="Replace in all files with"
                  placeholder="Replace with…"
                  spellCheck={false}
                  value={options.replacement}
                  onChange={(e) => update({ replacement: e.target.value })}
                />
              </label>
              <p className="project-replace-hint">
                Searches your words as you read them. Link and image addresses
                stay as they are.
              </p>
              <p
                className="project-replace-status"
                role="status"
                aria-live="polite"
              >
                {status}
              </p>
              {!!results?.length && options.query && !invalid && (
                <div
                  className="project-replace-results"
                  aria-label="Matches by file"
                  role="group"
                >
                  {results.map((file) => {
                    if (drawn >= rows) return null;
                    const keys = file.matches
                      .filter((m) => !m.crosses)
                      .map((m) => matchKey(file.doc.id, m));
                    const chosen = keys.filter((k) => !excluded.has(k)).length;
                    return (
                      <section
                        className="project-replace-file"
                        key={file.doc.id}
                      >
                        <label className="project-replace-file-heading">
                          <FileCheckbox
                            checked={chosen > 0}
                            partial={chosen > 0 && chosen < keys.length}
                            aria-label={`Replace in ${file.doc.title}`}
                            onChange={() => toggle(keys, chosen === 0)}
                          />
                          <span className="project-replace-title">
                            {file.doc.title}
                          </span>
                          {file.doc.folder && (
                            <span className="project-replace-folder">
                              {file.doc.folder}
                            </span>
                          )}
                          <span className="project-replace-count">
                            {chosen === file.matches.length
                              ? chosen
                              : `${chosen}/${file.matches.length}`}
                          </span>
                        </label>
                        <ul>
                          {file.matches.map((m, i) => {
                            if (drawn >= rows) return null;
                            drawn++;
                            const context = matchContext(
                              m.block,
                              { from: m.at, to: m.end },
                              90,
                              true,
                            );
                            const after = replacementFor(
                              m,
                              m.text,
                              options.replacement,
                              options.regex,
                            );
                            const k = matchKey(file.doc.id, m);
                            const on = !m.crosses && !excluded.has(k);
                            return (
                              <li
                                key={k}
                                className={on ? "" : "excluded"}
                                title={
                                  m.crosses
                                    ? "Crosses formatting: change this one by hand"
                                    : undefined
                                }
                              >
                                <input
                                  type="checkbox"
                                  checked={on}
                                  disabled={m.crosses}
                                  aria-label={
                                    m.crosses
                                      ? `Match ${i + 1} in ${file.doc.title} crosses formatting and is not replaced`
                                      : `Replace match ${i + 1} in ${file.doc.title}`
                                  }
                                  onChange={() => toggle([k], !on)}
                                />
                                <button
                                  type="button"
                                  className="project-replace-context"
                                  title="Open at this match"
                                  onClick={() => onOpen(file.doc.id, m.text)}
                                >
                                  {context.before}
                                  <del>{context.match}</del>
                                  {on && after && <ins>{after}</ins>}
                                  {context.after}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    );
                  })}
                  {drawn >= rows && totals.matches > rows && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="project-replace-more"
                      onClick={() => setRows((n) => n + ROWS)}
                    >
                      Show more matches
                    </Button>
                  )}
                </div>
              )}
              {error && (
                <p className="project-replace-warning" role="alert">
                  {error}
                </p>
              )}
              {confirming && (
                <div className="project-replace-confirm" role="alert">
                  <p>
                    <strong>
                      {summary(totals.chosen, totals.chosenFiles)} will change.
                    </strong>{" "}
                    Faden first saves each of{" "}
                    {totals.chosenFiles === 1 ? "this file" : "these files"} in
                    its version history as “{BEFORE_REPLACE}”, so you can undo
                    the replace file by file from Version history.
                    {desktop &&
                      " Files that are saved on your computer are saved there too; a file changed outside Faden is not overwritten."}
                  </p>
                </div>
              )}
            </div>
            {/* Keyed, so a step's buttons are never the last step's reused. */}
            <PanelFooter>
              <Button
                key={confirming ? "back" : "cancel"}
                ref={confirming ? backButton : undefined}
                type="button"
                variant="ghost"
                size="sm"
                disabled={step === "working"}
                onClick={() => {
                  if (!confirming) return close();
                  wentBack.current = true;
                  setStep("review");
                }}
              >
                {confirming ? "Back" : "Cancel"}
              </Button>
              {confirming ? (
                <Button
                  key="confirm"
                  type="button"
                  size="sm"
                  disabled={step === "working"}
                  // It can be just where Replace… was (confirmGuard.ts).
                  data-confirm
                  onClick={replace}
                >
                  {step === "working"
                    ? "Replacing…"
                    : `Replace ${plural(totals.chosen, "match", "matches")}`}
                </Button>
              ) : (
                <Button
                  key="review"
                  ref={replaceButton}
                  type="button"
                  size="sm"
                  disabled={!totals.chosen || searching || !!invalid}
                  onClick={() => setStep("confirm")}
                >
                  {flagOn("stone") ? "Replace" : "Replace…"}
                </Button>
              )}
            </PanelFooter>
          </>
        )}
      </Panel>
    </Dialog>
  );
}
