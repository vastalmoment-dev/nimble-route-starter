import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export interface AudioTrackOption {
  id: number;
  name: string;
  lang: string;
}

export function formatTime(t: number) {
  if (!Number.isFinite(t) || t < 0) return "0:00";
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60)
    .toString()
    .padStart(2, "0");
  return h ? `${h}:${m.toString().padStart(2, "0")}:${s}` : `${m}:${s}`;
}

export function CtrlButton({
  label,
  shortcutHint,
  keyShortcuts,
  testId,
  ariaPressed,
  wide,
  onClick,
  children,
}: {
  label: string;
  shortcutHint?: string;
  keyShortcuts?: string;
  testId?: string;
  ariaPressed?: boolean;
  wide?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={label}
      aria-pressed={ariaPressed}
      aria-keyshortcuts={keyShortcuts}
      title={shortcutHint ?? label}
      onClick={(e) => {
        if (e.detail > 0) e.currentTarget.blur();
        onClick();
      }}
      className={cn(
        "flex min-h-[38px] shrink-0 items-center justify-center gap-1 rounded-full transition hover:bg-foreground/15 [&_svg]:size-4 sm:min-h-[44px] sm:[&_svg]:size-5",
        wide ? "px-2 sm:px-3" : "min-w-[34px] sm:size-11 sm:min-w-[44px]",
      )}
    >
      {children}
    </button>
  );
}

export function MenuItem({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex min-h-[40px] w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition hover:bg-foreground/10",
        active && "text-cerulean",
      )}
    >
      {children}
      {active && <span className="size-1.5 rounded-full bg-cerulean" />}
    </button>
  );
}

export function ServerPillButton({
  active,
  disabled,
  testId,
  title,
  onClick,
  children,
  className,
}: {
  active: boolean;
  disabled?: boolean | undefined;
  testId?: string | undefined;
  title?: string | undefined;
  onClick: () => void;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1 text-xs font-semibold transition sm:min-h-[34px]",
        active
          ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
          : "border-foreground/15 bg-scrim/75 text-foreground/85 hover:border-cerulean/50 hover:text-foreground",
        disabled && "cursor-not-allowed opacity-45 hover:border-foreground/15",
        className,
      )}
    >
      {children}
    </button>
  );
}
