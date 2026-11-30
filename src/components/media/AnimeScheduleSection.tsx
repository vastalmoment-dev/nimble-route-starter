import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CalendarClock, Clock, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { filterByGenres, type GenreChipId } from "@/lib/catalog";
import { fetchAnimeSchedule } from "@/lib/catalog/anilist";
import {
  buildLocalScheduleDays,
  formatCountdown,
  formatScheduleDateTime,
  formatTimeZoneSummary,
  getLocalDateKey,
  getUserTimeZone,
} from "@/lib/catalog/schedule-utils";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { MediaImage } from "./MediaImage";

const INITIAL_VISIBLE_LIMIT = 12;

export function AnimeScheduleSection({
  genres,
  timeZoneOverride,
  initialNowMs,
}: {
  genres: GenreChipId[];
  timeZoneOverride?: string;
  initialNowMs?: number;
}) {
  const { lang, t } = useT();
  const [nowMs, setNowMs] = useState<number>(() => initialNowMs ?? Date.now());
  const [selectedDay, setSelectedDay] = useState<string>("all");
  const [expanded, setExpanded] = useState(false);

  const timeZone = useMemo(() => timeZoneOverride ?? getUserTimeZone(), [timeZoneOverride]);

  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ["anime-schedule", lang],
    queryFn: () => fetchAnimeSchedule(lang),
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 30,
  });

  const filteredEntries = useMemo(() => {
    const entries = data ?? [];
    if (entries.length === 0) return [];
    const matchingKeys = new Set(
      filterByGenres(
        entries.map((e) => e.media),
        genres,
      ).map((m) => m.key),
    );
    return entries.filter((e) => matchingKeys.has(e.media.key));
  }, [data, genres]);

  const dayTabs = useMemo(
    () => buildLocalScheduleDays(nowMs, 7, lang, timeZone),
    [nowMs, lang, timeZone],
  );

  const countsByDay = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of filteredEntries) {
      const k = getLocalDateKey(entry.airingAt * 1000, timeZone);
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return map;
  }, [filteredEntries, timeZone]);

  const activeEntries = useMemo(() => {
    if (selectedDay === "all") return filteredEntries;
    return filteredEntries.filter(
      (entry) => getLocalDateKey(entry.airingAt * 1000, timeZone) === selectedDay,
    );
  }, [filteredEntries, selectedDay, timeZone]);

  const visibleEntries = useMemo(
    () => (expanded ? activeEntries : activeEntries.slice(0, INITIAL_VISIBLE_LIMIT)),
    [activeEntries, expanded],
  );

  const tzLabel = useMemo(
    () => formatTimeZoneSummary(timeZone, nowMs, lang),
    [timeZone, nowMs, lang],
  );

  const handleSelectDay = (dayKey: string) => {
    setSelectedDay(dayKey);
    setExpanded(false);
  };

  return (
    <section
      id="schedule"
      data-testid="anime-schedule-section"
      aria-labelledby="anime-schedule-heading"
      className="space-y-4 px-4 pt-2 sm:px-8 lg:px-12"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-5 text-cerulean" aria-hidden="true" />
            <h2
              id="anime-schedule-heading"
              className="font-display text-xl font-bold tracking-tight sm:text-2xl"
            >
              {t("schedule.title")}
            </h2>
          </div>
          <p className="text-xs text-muted-foreground sm:text-sm">
            {t("schedule.subtitle")} ·{" "}
            <span data-testid="schedule-timezone" className="font-medium text-foreground/85">
              {tzLabel}
            </span>
          </p>
        </div>
      </div>

      {/* Horizontal day filter tabs with 44px mobile touch targets */}
      <div
        role="tablist"
        aria-label={t("schedule.title")}
        className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&>*]:shrink-0 [&::-webkit-scrollbar]:hidden"
      >
        <button
          type="button"
          role="tab"
          aria-selected={selectedDay === "all"}
          data-testid="schedule-day-all"
          onClick={() => handleSelectDay("all")}
          className={cn(
            "inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition sm:min-h-[36px]",
            selectedDay === "all"
              ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
              : "border-foreground/10 bg-surface text-muted-foreground hover:border-foreground/25 hover:text-foreground",
          )}
        >
          <span>{t("schedule.allUpcoming")}</span>
          {!isLoading && (
            <span className="tabular-nums opacity-80">({filteredEntries.length})</span>
          )}
        </button>

        {dayTabs.map((day) => {
          const count = countsByDay.get(day.key) ?? 0;
          const isSelected = selectedDay === day.key;
          return (
            <button
              key={day.key}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`schedule-day-${day.key}`}
              onClick={() => handleSelectDay(day.key)}
              className={cn(
                "inline-flex min-h-[44px] flex-col items-start justify-center rounded-lg border px-3 py-1 text-left transition sm:min-h-[36px] sm:flex-row sm:items-center sm:gap-1.5 sm:py-1.5",
                isSelected
                  ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                  : "border-foreground/10 bg-surface text-muted-foreground hover:border-foreground/25 hover:text-foreground",
              )}
            >
              <span className="text-xs font-semibold leading-tight">{day.label}</span>
              <span className="text-[11px] leading-tight opacity-80">
                {day.shortDate} · <span className="tabular-nums">{count}</span>
              </span>
            </button>
          );
        })}
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div
              key={i}
              className="flex h-24 items-center gap-3 rounded-xl border border-foreground/5 bg-surface/60 p-2.5 skeleton-shimmer"
            />
          ))}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-foreground/10 bg-surface/60 px-4 py-10 text-center">
          <p className="text-sm text-muted-foreground">{t("schedule.errorLoad")}</p>
          <Button
            type="button"
            variant="glass"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="min-h-[40px]"
          >
            <RefreshCw className={cn("size-3.5", isFetching && "animate-spin")} />{" "}
            {t("common.retry")}
          </Button>
        </div>
      ) : activeEntries.length === 0 ? (
        <div className="rounded-xl border border-foreground/10 bg-surface/50 px-4 py-10 text-center text-sm text-muted-foreground">
          {t("schedule.emptyDay")}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleEntries.map((entry) => {
              const dt = formatScheduleDateTime(entry.airingAt, lang, nowMs, timeZone);
              const countdown = formatCountdown(entry.airingAt, nowMs, lang);
              const dateDisplay = dt.dayRelativeLabel
                ? `${dt.dayRelativeLabel} · ${dt.dateLabel}`
                : dt.dateLabel;

              return (
                <Link
                  key={entry.scheduleId}
                  to="/title/$source/$id"
                  params={{ source: "anilist", id: entry.media.id }}
                  data-testid={`schedule-card-${entry.scheduleId}`}
                  className="group/sched flex items-center gap-3 rounded-xl border border-foreground/10 bg-surface/85 p-2.5 transition hover:border-cerulean/50 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="relative aspect-[2/3] w-14 shrink-0 overflow-hidden rounded-md bg-scrim ring-1 ring-foreground/10 sm:w-16">
                    <MediaImage
                      src={entry.media.poster ?? entry.media.posterHd}
                      fallbackSrc={entry.media.posterHd ?? entry.media.backdrop}
                      source="anilist"
                      itemId={entry.media.id}
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover transition duration-300 group-hover/sched:scale-105"
                      fallback={
                        <div className="flex size-full items-center justify-center p-1 text-center font-display text-[10px] font-semibold leading-tight text-muted-foreground">
                          {entry.media.title}
                        </div>
                      }
                    />
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="truncate text-[11px] font-medium text-muted-foreground">
                      <span className="font-semibold text-foreground/90">
                        {t("schedule.episodeShort")} {entry.episode}
                      </span>{" "}
                      · {dateDisplay} ·{" "}
                      <span className="tabular-nums text-foreground/90">{dt.timeLabel}</span>
                    </p>

                    <h3 className="line-clamp-2 font-display text-sm font-semibold leading-snug text-foreground transition group-hover/sched:text-cerulean">
                      {entry.media.title}
                    </h3>

                    <p
                      data-testid={`schedule-countdown-${entry.scheduleId}`}
                      className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold tabular-nums text-cerulean"
                    >
                      <Clock className="size-3 shrink-0" aria-hidden="true" />
                      <span>{countdown.text}</span>
                    </p>
                  </div>
                </Link>
              );
            })}
          </div>

          {activeEntries.length > INITIAL_VISIBLE_LIMIT && (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="glass"
                size="sm"
                onClick={() => setExpanded((prev) => !prev)}
                className="min-h-[44px] rounded-lg px-4 text-xs sm:min-h-[36px]"
              >
                {expanded
                  ? t("schedule.showLess")
                  : t("schedule.showMore").replace("{count}", String(activeEntries.length))}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
