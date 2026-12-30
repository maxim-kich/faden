import { useEffect, useState } from "react";
import { ChartNoAxesColumn, Target } from "lucide-react";
import {
  dayKey,
  docTarget,
  docWords,
  folderWords,
  targetProgress,
  todayWords,
  type WritingGoals as Goals,
} from "./goals";
import type { Workspace, WritingDoc } from "./types";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { DocumentPanel, StatsPanel } from "./onDemand";
import "./goals.css";

/** Re-renders at local midnight, so today rolls over on an open app. */
function useToday() {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    const now = new Date();
    const midnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      1,
    );
    const timer = setTimeout(
      () => setToday(dayKey(new Date())),
      midnight.getTime() - now.getTime(),
    );
    return () => clearTimeout(timer);
  }, [today]);
  return today;
}

export const n = (v: number) => v.toLocaleString();
export const unit = (v: number) => (Math.abs(v) === 1 ? "word" : "words");
export const words = (v: number) => `${n(v)} ${unit(v)}`;
export const percent = (part: number, whole: number) =>
  whole > 0 ? Math.max(0, Math.min(100, (part / whole) * 100)) : 0;

export type OnGoals = (update: (goals: Goals) => Goals) => void;
/** A panel takes focus itself when it opens, so no link inside shows a
 *  focus ring until the writer tabs to it. */
const focusPanel = (e: Event) => {
  e.preventDefault();
  (e.currentTarget as HTMLElement).focus();
};

export function Meter({ value, met }: { value: number; met?: boolean }) {
  return (
    <span className="goals-meter" data-met={met || undefined} aria-hidden>
      <span style={{ width: `${value}%` }} />
    </span>
  );
}

/**
 * The word count in the top bar. It opens a small panel about the open
 * document: its words, reading time and target. The line under the count
 * tracks that target, when there is one. With a Scroll open (`scroll`, its
 * folder) it counts the Scroll's files, and a Scroll has no target.
 */
export default function WritingGoals({
  workspace,
  doc,
  scroll,
  selectedWords,
  onGoals,
}: {
  workspace: Workspace;
  doc: WritingDoc;
  scroll?: string | null;
  selectedWords: number;
  onGoals: OnGoals;
}) {
  const [open, setOpen] = useState(false);
  useToday();
  const now = new Date();
  const count = scroll ? folderWords(workspace.docs, scroll) : docWords(doc);
  const target = scroll ? undefined : docTarget(workspace.goals, doc);
  const progress = target && targetProgress(workspace.docs, target, now);
  const label =
    (selectedWords > 0 ? `${n(selectedWords)} of ` : "") + words(count);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="goals-trigger"
          aria-label={`${label}${target ? `. Target ${words(target.words)}` : ""}. ${scroll ? "Scroll words" : "Document words and target"}`}
        >
          <span className="word-count">{label}</span>
          <Target className="goals-phone-icon" size={16} aria-hidden />
          {target && progress && (
            <Meter
              value={percent(progress.words, target.words)}
              met={progress.remaining === 0}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        onOpenAutoFocus={focusPanel}
        className="goals-panel w-72"
        aria-label={scroll ? "This Scroll" : "This document"}
      >
        <DocumentPanel
          onMissing={() => setOpen(false)}
          workspace={workspace}
          doc={scroll ? null : doc}
          count={count}
          now={now}
          onGoals={onGoals}
        />
      </PopoverContent>
    </Popover>
  );
}

/** A ring around the statistics icon that fills with the day's goal. */
function Ring({ value, met }: { value: number; met: boolean }) {
  const r = 13;
  const length = 2 * Math.PI * r;
  return (
    // The button sizes every svg inside it to 16px; a "size-" class opts
    // the ring out of that.
    <span className="stats-ring" aria-hidden>
      <svg className="size-full" viewBox="0 0 30 30">
        <circle cx="15" cy="15" r={r} />
        <circle
          cx="15"
          cy="15"
          r={r}
          data-met={met || undefined}
          strokeDasharray={length}
          strokeDashoffset={length * (1 - value / 100)}
        />
      </svg>
    </span>
  );
}

/**
 * Writing statistics, from the sidebar's bottom row: words today and this
 * session, the daily goal and the last fourteen days. With a daily goal a
 * ring around the icon fills as the day goes on.
 */
export function WritingStats({
  workspace,
  onGoals,
}: {
  workspace: Workspace;
  onGoals: OnGoals;
}) {
  const [open, setOpen] = useState(false);
  useToday();
  const now = new Date();
  const goals = workspace.goals;
  const daily = goals?.daily;
  const today = todayWords(goals, now);
  const label = `Writing statistics${daily ? `, today ${n(today)} of ${words(daily)}` : ""}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="stats-trigger"
              aria-label={label}
            >
              {daily && (
                <Ring value={percent(today, daily)} met={today >= daily} />
              )}
              <ChartNoAxesColumn size={14} aria-hidden />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>Writing statistics</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={16}
        onOpenAutoFocus={focusPanel}
        className="goals-panel w-80"
        aria-label="Writing statistics"
      >
        <StatsPanel
          onMissing={() => setOpen(false)}
          goals={goals}
          now={now}
          onGoals={onGoals}
        />
      </PopoverContent>
    </Popover>
  );
}
