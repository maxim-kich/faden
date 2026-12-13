import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A titled group of settings rows on a card. */
export function SettingsSection({
  title,
  description,
  action,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn("settings-section grid grid-cols-1 gap-2.5", className)}
    >
      <div className="settings-heading flex min-h-7 flex-wrap items-end justify-between gap-x-4 gap-y-1 px-1">
        <div className="grid gap-0.5">
          <h3 id={id} className="text-sm font-semibold text-foreground">
            {title}
          </h3>
          {description && (
            <p className="text-xs text-muted-foreground">{description}</p>
          )}
        </div>
        {action}
      </div>
      <div className="settings-card divide-y rounded-xl border bg-card">
        {children}
      </div>
    </section>
  );
}

/** One setting: label and help on the left, its control on the right. */
export function SettingsRow({
  title,
  description,
  control,
  children,
  htmlFor,
  stack = false,
}: {
  title: string;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  htmlFor?: string;
  /** Puts the control under the text, for wide controls. */
  stack?: boolean;
}) {
  const TitleTag = htmlFor ? "label" : "div";
  return (
    <div className="settings-row grid gap-3 px-4 py-3.5">
      <div
        className={cn(
          "flex gap-x-6 gap-y-3",
          stack
            ? "flex-col"
            : "flex-col md:flex-row md:items-center md:justify-between",
        )}
      >
        <div className="grid min-w-0 gap-1">
          <TitleTag
            {...(htmlFor ? { htmlFor } : {})}
            className="text-sm font-medium text-foreground [overflow-wrap:anywhere]"
          >
            {title}
          </TitleTag>
          {description && (
            <div className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
              {description}
            </div>
          )}
        </div>
        {control && (
          <div className={cn("min-w-0", !stack && "md:shrink-0")}>
            {control}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
