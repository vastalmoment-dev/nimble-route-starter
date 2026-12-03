import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { MediaCard } from "@/components/media/MediaCard";
import { Button } from "@/components/ui/button";
import { matchesGenre, sectionQuery, type GenreChipId } from "@/lib/catalog";
import { dedupe } from "@/lib/catalog/shelves";
import { SECTION_META, type MediaItem, type SectionId } from "@/lib/catalog/types";
import { getSectionMeta, useT, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type MoodPresetId =
  "all" | "adrenaline" | "laughs" | "dark" | "scifi" | "emotional" | "animated";

interface MoodPreset {
  id: MoodPresetId;
  labelKey: TranslationKey;
  genre: GenreChipId | null;
}

const MOOD_PRESETS: MoodPreset[] = [
  { id: "all", labelKey: "mood.allVibes", genre: null },
  { id: "adrenaline", labelKey: "mood.adrenaline", genre: "action" },
  { id: "laughs", labelKey: "mood.laughs", genre: "comedy" },
  { id: "dark", labelKey: "mood.dark", genre: "horror" },
  { id: "scifi", labelKey: "mood.scifi", genre: "scifi" },
  { id: "emotional", labelKey: "mood.emotional", genre: "drama" },
  { id: "animated", labelKey: "mood.animated", genre: "animation" },
];

const SECTION_FILTERS: (SectionId | "all")[] = [
  "all",
  "anime",
  "k-dramas",
  "hollywood",
  "bollywood",
  "tollywood",
  "nollywood",
  "cartoons",
];

function matchesMoodPreset(item: MediaItem, preset: MoodPresetId): boolean {
  const cfg = MOOD_PRESETS.find((m) => m.id === preset);
  if (!cfg || !cfg.genre) return true;
  if (matchesGenre(item, cfg.genre)) return true;
  const hay = `${item.title} ${item.description} ${(item.genres ?? []).join(" ")}`.toLowerCase();
  if (preset === "dark") {
    return /\b(thriller|crime|mystery|dark|horror|zombie|psychological|suspense)\b/.test(hay);
  }
  if (preset === "emotional") {
    return /\b(drama|romance|family|melodrama|slice of life)\b/.test(hay);
  }
  if (preset === "adrenaline") {
    return /\b(action|adventure|martial|combat|shonen|superhero|spy|war)\b/.test(hay);
  }
  return false;
}

export function MoodPage() {
  const { lang, t } = useT();
  const [mood, setMood] = useState<MoodPresetId>("all");
  const [section, setSection] = useState<SectionId | "all">("all");
  const { data, isLoading, isError, refetch, isFetching } = useQuery(sectionQuery("home", lang));

  const pool = useMemo(() => {
    if (!data) return [];
    const base = data.items.length > 0 ? data.items : data.shelves.flatMap((s) => s.items);
    return dedupe(base);
  }, [data]);

  const results = useMemo(() => {
    return pool.filter((item) => {
      if (section !== "all" && item.section !== section) return false;
      return matchesMoodPreset(item, mood);
    });
  }, [pool, section, mood]);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-20 pt-24 sm:px-8 lg:px-12">
      <header className="max-w-2xl">
        <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.24em] text-cerulean">
          <Sparkles className="size-3.5" aria-hidden="true" />
          <span>{t("mood.kicker")}</span>
        </p>
        <h1 className="mt-3 font-display text-3xl font-bold tracking-tight text-balance md:text-5xl">
          <span className="text-brand-gradient">{t("mood.title")}</span>
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">
          {t("mood.subtitle")}
        </p>
      </header>

      <div className="mt-8 space-y-4">
        <div role="group" aria-label={t("mood.title")} className="flex flex-wrap gap-2">
          {MOOD_PRESETS.map((preset) => {
            const active = mood === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => setMood(preset.id)}
                className={cn(
                  "min-h-[40px] rounded-full border px-4 py-1.5 text-xs font-semibold transition sm:min-h-0",
                  active
                    ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                    : "border-foreground/10 bg-surface text-muted-foreground hover:text-foreground",
                )}
              >
                {t(preset.labelKey)}
              </button>
            );
          })}
        </div>

        <div role="group" aria-label={t("mood.allSections")} className="flex flex-wrap gap-2">
          {SECTION_FILTERS.map((sec) => {
            const active = section === sec;
            const label =
              sec === "all"
                ? t("mood.allSections")
                : (getSectionMeta(sec, lang)?.label ?? SECTION_META[sec].label);
            return (
              <button
                key={sec}
                type="button"
                aria-pressed={active}
                onClick={() => setSection(sec)}
                className={cn(
                  "min-h-[36px] rounded-lg border px-3 py-1 text-xs font-medium transition sm:min-h-0",
                  active
                    ? "border-cerulean/60 bg-cerulean/15 text-cerulean"
                    : "border-foreground/10 bg-surface/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {isLoading ? (
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="aspect-[2/3] animate-pulse rounded-xl bg-surface/70" />
          ))}
        </div>
      ) : isError || !data ? (
        <div className="mt-12 flex flex-col items-center justify-center rounded-2xl border border-foreground/10 bg-surface/50 px-6 py-14 text-center">
          <h2 className="font-display text-xl font-bold">{t("section.shelfErrorTitle")}</h2>
          <p className="mt-2 max-w-sm text-sm text-muted-foreground">
            {t("section.shelfErrorDesc")}
          </p>
          <Button
            variant="brand"
            size="lg"
            onClick={() => void refetch()}
            disabled={isFetching}
            className="mt-5"
          >
            <RefreshCw className={cn("size-4", isFetching && "animate-spin")} />
            <span>{t("common.tryAgain")}</span>
          </Button>
        </div>
      ) : results.length === 0 ? (
        <div className="mt-10 rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-12 text-center text-sm text-muted-foreground">
          {t("mood.empty")}
        </div>
      ) : (
        <div className="mt-8">
          <p className="mb-4 text-xs font-medium text-muted-foreground">
            {t("mood.resultsCount").replace("{count}", String(results.length))}
          </p>
          <div
            data-testid="mood-results-grid"
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
          >
            {results.slice(0, 48).map((item) => (
              <MediaCard key={item.key} item={item} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
