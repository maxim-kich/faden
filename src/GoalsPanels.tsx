// The panels the word count and writing statistics open
// (WritingGoals.tsx), loaded on demand with their styles (onDemand.tsx).
import { useRef, useState, type FormEvent } from "react";
import {
  docTarget,
  readingMinutes,
  recentDays,
  removeTarget,
  sessionWords,
  setDailyGoal,
  setTarget,
  streak,
  targetProgress,
  todayWords,
  type GoalTarget,
  type WritingGoals as Goals,
} from "./goals";
import type { Workspace, WritingDoc } from "./types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Meter, n, percent, unit, words, type OnGoals } from "./WritingGoals";
import "./ui/stats.css";
import "./goalsPanels.css";

/** A count's number is set large and its word muted beside it. */
const figure = (v: number) => (
  <>
    {n(v)} <span>{unit(v)}</span>
  </>
);

function minutes(m: number) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
function dateLabel(key: string, long = false) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    ...(long ? { weekday: "short" } : {}),
    day: "numeric",
    month: "short",
    ...(y !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Focus goes back to the panel when a form inside it closes, so Escape
 *  still closes the panel. */
function usePanelFocus() {
  const ref = useRef<HTMLDivElement>(null);
  return [
    ref,
    () => requestAnimationFrame(() => ref.current?.focus()),
  ] as const;
}

/** A section title with its one small action on the right. */
function Heading({
  id,
  title,
  action,
  onAction,
}: {
  id: string;
  title: string;
  action?: string;
  onAction(): void;
}) {
  return (
    <div className="goals-heading">
      <h3 id={id}>{title}</h3>
      {action && (
        <Button
          variant="ghost"
          size="xs"
          className="goals-action"
          onClick={onAction}
        >
          {action}
        </Button>
      )}
    </div>
  );
}

export function DocumentPanel({
  workspace,
  doc,
  count,
  now,
  onGoals,
}: {
  workspace: Workspace;
  /** Null for a Scroll, which has no target. */
  doc: WritingDoc | null;
  count: number;
  now: Date;
  onGoals: OnGoals;
}) {
  const target = doc ? docTarget(workspace.goals, doc) : undefined;
  const [editing, setEditing] = useState(false);
  const [panel, refocus] = usePanelFocus();
  const close = () => {
    setEditing(false);
    refocus();
  };
  const reading = readingMinutes(count);
  return (
    <div className="goals-sections" ref={panel} tabIndex={-1}>
      <section aria-label="Word count">
        <p className="goals-figure goals-figure-large">{figure(count)}</p>
        <p className="goals-note">
          {reading
            ? `About ${minutes(reading)} to read`
            : "Nothing to read yet"}
        </p>
      </section>
      {doc && (
        <section aria-labelledby="goals-target">
          <Heading
            id="goals-target"
            title="Target"
            action={editing ? undefined : target ? "Edit" : "Set target"}
            onAction={() => setEditing(true)}
          />
          {editing ? (
            <TargetForm
              doc={doc}
              target={target}
              onSave={(next) => {
                onGoals((g) => setTarget(g, next));
                close();
              }}
              onRemove={() => {
                if (target) onGoals((g) => removeTarget(g, target));
                close();
              }}
              onCancel={close}
            />
          ) : (
            target && (
              <TargetRow workspace={workspace} target={target} now={now} />
            )
          )}
        </section>
      )}
    </div>
  );
}

export function StatsPanel({
  goals,
  now,
  onGoals,
}: {
  goals?: Goals;
  now: Date;
  onGoals: OnGoals;
}) {
  const daily = goals?.daily;
  const today = todayWords(goals, now);
  const [editing, setEditing] = useState(false);
  const [panel, refocus] = usePanelFocus();
  const close = () => {
    setEditing(false);
    refocus();
  };
  return (
    <div className="goals-sections" ref={panel} tabIndex={-1}>
      <section aria-labelledby="goals-session">
        <h3 id="goals-session">This session</h3>
        <p className="goals-figure">{figure(sessionWords(goals))}</p>
      </section>
      <section aria-labelledby="goals-today">
        <Heading
          id="goals-today"
          title="Today"
          action={editing ? undefined : daily ? "Edit goal" : "Set goal"}
          onAction={() => setEditing(true)}
        />
        {editing ? (
          <DailyForm
            daily={daily}
            onSave={(value) => {
              onGoals((g) => setDailyGoal(g, value, new Date()));
              close();
            }}
            onCancel={close}
          />
        ) : (
          <>
            <p className="goals-figure">
              {daily ? (
                <>
                  {n(today)} <span>of {words(daily)}</span>
                </>
              ) : (
                figure(today)
              )}
            </p>
            {daily && (
              <Meter value={percent(today, daily)} met={today >= daily} />
            )}
          </>
        )}
      </section>
      <HistorySection goals={goals} now={now} />
    </div>
  );
}

/** The last fourteen days as bars. With a daily goal, a dashed line marks
 *  it, days that met it are solid, and the streak is named. Without one,
 *  the bars are scaled to the busiest day. */
function HistorySection({ goals, now }: { goals?: Goals; now: Date }) {
  const days = recentDays(goals, now);
  const daily = goals?.daily;
  const run = daily ? streak(goals, now) : 0;
  const top = Math.max(daily ?? 0, ...days.map((d) => d.words), 1);
  const goalLine = daily ? percent(daily, top) : 0;
  return (
    <section aria-labelledby="goals-history">
      <h3 id="goals-history">Last 14 days</h3>
      {run > 0 && (
        <p className="goals-figure">
          {run} {run === 1 ? "day" : "days"} <span>meeting your goal</span>
        </p>
      )}
      <ol className="goals-history" aria-label="Words written each day">
        {goalLine > 0 && (
          <li
            className="goals-goal-line"
            style={{ bottom: `${goalLine}%` }}
            aria-hidden
          />
        )}
        {days.map((d, i) => (
          <li
            key={d.date}
            data-met={d.met || undefined}
            data-today={i === days.length - 1 || undefined}
            title={`${dateLabel(d.date, true)}: ${words(d.words)}${d.met ? ", goal met" : ""}`}
          >
            <span style={{ height: `${percent(d.words, top)}%` }} />
            <span className="sr-only">
              {dateLabel(d.date, true)}: {words(d.words)}
              {d.met ? ", goal met" : ""}
            </span>
          </li>
        ))}
      </ol>
      <p className="goals-axis" aria-hidden>
        <span>{dateLabel(days[0].date)}</span>
        <span>Today</span>
      </p>
    </section>
  );
}

function TargetRow({
  workspace,
  target,
  now,
}: {
  workspace: Workspace;
  target: GoalTarget;
  now: Date;
}) {
  const p = targetProgress(workspace.docs, target, now);
  return (
    <div className="goals-target">
      <p className="goals-figure">
        {n(p.words)} <span>of {words(target.words)}</span>
      </p>
      <Meter value={percent(p.words, target.words)} met={p.remaining === 0} />
      {target.deadline && (
        <p className="goals-note">Deadline {dateLabel(target.deadline)}</p>
      )}
    </div>
  );
}

function wholeNumber(value: string) {
  const v = Number(value.replace(/[\s,.'’]/g, ""));
  return Number.isSafeInteger(v) && v > 0 ? v : null;
}

function DailyForm({
  daily,
  onSave,
  onCancel,
}: {
  daily?: number;
  onSave(value: number | undefined): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(daily ? String(daily) : "500");
  const valid = wholeNumber(value);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid && valid <= 1_000_000) onSave(valid);
  };
  return (
    <form className="goals-form" onSubmit={submit}>
      <Label htmlFor="goals-daily">Words a day</Label>
      <Input
        id="goals-daily"
        inputMode="numeric"
        autoFocus
        value={value}
        aria-invalid={!valid || undefined}
        onChange={(e) => setValue(e.target.value)}
      />
      <div className="goals-actions">
        <Button type="submit" size="xs" disabled={!valid}>
          Save
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        {daily && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="goals-push"
            onClick={() => onSave(undefined)}
          >
            Remove goal
          </Button>
        )}
      </div>
    </form>
  );
}

function TargetForm({
  doc,
  target,
  onSave,
  onRemove,
  onCancel,
}: {
  doc: WritingDoc;
  target?: GoalTarget;
  onSave(target: GoalTarget): void;
  onRemove(): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(target ? String(target.words) : "");
  const [deadline, setDeadline] = useState(target?.deadline ?? "");
  const valid = wholeNumber(value);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || valid > 100_000_000) return;
    onSave({
      scope: "doc",
      id: doc.id,
      words: valid,
      ...(/^\d{4}-\d{2}-\d{2}$/.test(deadline) ? { deadline } : {}),
    });
  };
  return (
    <form className="goals-form" onSubmit={submit}>
      <Label htmlFor="goals-target-words">Words</Label>
      <Input
        id="goals-target-words"
        inputMode="numeric"
        placeholder="80,000"
        autoFocus
        value={value}
        aria-invalid={(value !== "" && !valid) || undefined}
        onChange={(e) => setValue(e.target.value)}
      />
      <Label htmlFor="goals-deadline">
        Deadline <span className="goals-optional">(optional)</span>
      </Label>
      <Input
        id="goals-deadline"
        type="date"
        value={deadline}
        onChange={(e) => setDeadline(e.target.value)}
      />
      <div className="goals-actions">
        <Button type="submit" size="xs" disabled={!valid}>
          Save
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        {target && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="goals-push"
            onClick={onRemove}
          >
            Remove target
          </Button>
        )}
      </div>
    </form>
  );
}
