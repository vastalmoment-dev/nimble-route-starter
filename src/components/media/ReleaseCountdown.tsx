import { CalendarClock, Clock3 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getReleaseCountdownInfo } from "@/lib/catalog/release-countdown";
import type { MediaDetail, MediaItem } from "@/lib/catalog/types";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface ReleaseCountdownProps {
  item: MediaItem | Partial<MediaDetail>;
  episode?: number | null;
  season?: number | null;
  lang?: "en" | "fr";
  variant?: "full" | "compact";
  className?: string;
  "data-testid"?: string;
}

function padTwo(val: number): string {
  return String(Math.max(0, Math.floor(val))).padStart(2, "0");
}

export function ReleaseCountdown({
  item,
  episode = null,
  season = null,
  lang: langProp,
  variant = "full",
  className,
  "data-testid": testId = "anime-release-countdown",
}: ReleaseCountdownProps) {
  const { lang: siteLang, t } = useT();
  const lang = langProp ?? siteLang;
  const [nowMs, setNowMs] = useState(() => Date.now());

  const info = useMemo(
    () =>
      getReleaseCountdownInfo(item, {
        episode,
        season,
        lang,
        nowMs,
      }),
    [item, episode, season, lang, nowMs],
  );

  useEffect(() => {
    if (!info.isUnreleased || info.precision !== "exact") return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [info.isUnreleased, info.precision]);

  if (!info.isUnreleased) return null;

  const isCompact = variant === "compact";

  return (
    <div
      data-testid={testId}
      data-precision={info.precision}
      className={cn(
        "w-full rounded-xl border border-foreground/15 bg-scrim/85 text-foreground backdrop-blur-md",
        isCompact ? "p-4" : "max-w-lg p-5 sm:p-6",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.2em] text-cerulean">
          <CalendarClock className="size-4 shrink-0" aria-hidden="true" />
          <span>{t("watch.notOutYet")}</span>
        </div>
        {info.episodeNumber != null && (
          <span className="text-xs font-semibold tabular-nums text-muted-foreground">
            {t("detail.episode")} {info.episodeNumber}
          </span>
        )}
      </div>

      {info.precision === "exact" ? (
        <>
          <p className="mt-2.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t("watch.releasesIn")}
          </p>
          <div className="mt-2 grid grid-cols-4 gap-2 sm:gap-3">
            <div
              data-testid="release-countdown-days"
              className="flex flex-col items-center justify-center rounded-lg border border-foreground/15 bg-background/70 px-2 py-2.5"
            >
              <span className="font-display text-xl font-bold tabular-nums leading-none text-foreground sm:text-2xl">
                {padTwo(info.days)}
              </span>
              <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("watch.daysLabel")}
              </span>
            </div>
            <div
              data-testid="release-countdown-hours"
              className="flex flex-col items-center justify-center rounded-lg border border-foreground/15 bg-background/70 px-2 py-2.5"
            >
              <span className="font-display text-xl font-bold tabular-nums leading-none text-foreground sm:text-2xl">
                {padTwo(info.hours)}
              </span>
              <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("watch.hoursLabel")}
              </span>
            </div>
            <div
              data-testid="release-countdown-minutes"
              className="flex flex-col items-center justify-center rounded-lg border border-foreground/15 bg-background/70 px-2 py-2.5"
            >
              <span className="font-display text-xl font-bold tabular-nums leading-none text-foreground sm:text-2xl">
                {padTwo(info.minutes)}
              </span>
              <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("watch.minutesLabel")}
              </span>
            </div>
            <div
              data-testid="release-countdown-seconds"
              className="flex flex-col items-center justify-center rounded-lg border border-foreground/15 bg-background/70 px-2 py-2.5"
            >
              <span className="font-display text-xl font-bold tabular-nums leading-none text-cerulean sm:text-2xl">
                {padTwo(info.seconds)}
              </span>
              <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("watch.secondsLabel")}
              </span>
            </div>
          </div>
          {info.formattedDate && (
            <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock3 className="size-3.5 shrink-0 text-cerulean" aria-hidden="true" />
              <span>
                {t("watch.scheduledRelease")}:{" "}
                <span className="font-semibold text-foreground">{info.formattedDate}</span>
              </span>
            </div>
          )}
        </>
      ) : (
        <div className="mt-3 rounded-lg border border-foreground/10 bg-background/60 px-3.5 py-3">
          <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t("watch.scheduledRelease")}
          </p>
          <p
            data-testid="release-countdown-date"
            className="mt-1 font-display text-lg font-bold tabular-nums text-foreground sm:text-xl"
          >
            {info.formattedDate || t("watch.releaseDateTba")}
          </p>
        </div>
      )}
    </div>
  );
}
