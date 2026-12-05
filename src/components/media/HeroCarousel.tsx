import { QueryClientContext } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Info, Play, Star } from "lucide-react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SECTION_META, type MediaItem } from "@/lib/catalog/types";
import { getSectionMeta, useT } from "@/lib/i18n";
import { useShowProgress } from "@/lib/player/progress";
import { prefetchPlayIntentMetadata } from "@/lib/stream/preconnect";
import { cn } from "@/lib/utils";
import { DownloadButton } from "./DownloadButton";
import { MediaImage } from "./MediaImage";
import { useMediaModal } from "./MediaModalContext";
import { WatchlistButton } from "./WatchlistButton";

function HeroWatchLink({ item }: { item: MediaItem }) {
  const { lang, t } = useT();
  const queryClient = useContext(QueryClientContext);
  const { last } = useShowProgress(item.source, item.id);
  const label = last
    ? item.mediaType === "movie"
      ? t("common.resumeMovie")
      : item.source !== "anilist" && last.season > 1
        ? `${t("common.resume")} S${last.season}·E${last.episode}`
        : `${t("common.resume")} ${lang === "fr" ? "Ép." : "Ep"} ${last.episode}`
    : item.mediaType === "movie"
      ? t("common.watchMovie")
      : t("common.watchNow");
  const search = last
    ? item.source === "anilist"
      ? { ep: last.episode, ...(last.audio ? { audio: last.audio } : {}) }
      : item.mediaType === "movie"
        ? {}
        : { season: last.season, ep: last.episode }
    : {};

  const warm = () =>
    prefetchPlayIntentMetadata({
      item,
      queryClient,
      lang,
      season: last?.season ?? 1,
      episode: last?.episode ?? 1,
      audio: last?.audio ?? "sub",
      includeStream: true,
    });

  return (
    <Button asChild variant="hero" size="xl">
      <Link
        to="/watch/$source/$id"
        params={{ source: item.source, id: item.id }}
        search={search}
        onMouseEnter={warm}
        onFocus={warm}
        onPointerDown={warm}
        onTouchStart={warm}
      >
        <Play /> {label}
      </Link>
    </Button>
  );
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("a, button, input, select, textarea, [role='button']"));
}

export function HeroCarousel({ items }: { items: MediaItem[] }) {
  const { lang, t } = useT();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const pointerDragRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const { open } = useMediaModal();

  const safeIndex = items.length ? Math.min(index, items.length - 1) : 0;

  useEffect(() => {
    if (items.length > 0 && index >= items.length) {
      setIndex(0);
    }
  }, [index, items.length]);

  const goToPrev = useCallback(() => {
    if (items.length < 2) return;
    setIndex((i) => (i - 1 + items.length) % items.length);
  }, [items.length]);

  const goToNext = useCallback(() => {
    if (items.length < 2) return;
    setIndex((i) => (i + 1) % items.length);
  }, [items.length]);

  useEffect(() => {
    if (paused || items.length < 2) return;
    const timer = setTimeout(() => setIndex((i) => (i + 1) % items.length), 8000);
    return () => clearTimeout(timer);
  }, [paused, items.length, safeIndex]);

  if (!items.length) return <div className="h-28" />;

  return (
    <section
      tabIndex={0}
      className="relative h-[72vh] min-h-[470px] w-full touch-pan-y select-none overflow-hidden focus:outline-none sm:h-[78vh] sm:min-h-[540px]"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => {
        setPaused(false);
        pointerDragRef.current = null;
      }}
      onKeyDown={(e) => {
        if (items.length < 2) return;
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          goToPrev();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          goToNext();
        }
      }}
      onTouchStart={(e) => {
        if (items.length < 2 || isInteractiveTarget(e.target)) {
          touchStartRef.current = null;
          return;
        }
        const touch = e.touches[0];
        if (!touch) return;
        touchStartRef.current = { x: touch.clientX, y: touch.clientY };
      }}
      onTouchEnd={(e) => {
        const start = touchStartRef.current;
        touchStartRef.current = null;
        if (!start || items.length < 2) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx < 0) goToNext();
          else goToPrev();
        }
      }}
      onTouchCancel={() => {
        touchStartRef.current = null;
      }}
      onPointerDown={(e) => {
        if (
          items.length < 2 ||
          e.pointerType === "touch" ||
          e.button !== 0 ||
          isInteractiveTarget(e.target)
        ) {
          pointerDragRef.current = null;
          return;
        }
        pointerDragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const start = pointerDragRef.current;
        pointerDragRef.current = null;
        if (!start || e.pointerId !== start.id || items.length < 2) return;
        const dx = e.clientX - start.x;
        const dy = e.clientY - start.y;
        if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          if (dx < 0) goToNext();
          else goToPrev();
        }
      }}
      onPointerCancel={() => {
        pointerDragRef.current = null;
      }}
      aria-roledescription="carousel"
    >
      {items.map((item, i) => {
        const active = i === safeIndex;
        const meta = SECTION_META[item.section];
        const localizedMeta = getSectionMeta(item.section, lang);
        return (
          <div
            key={item.key}
            aria-hidden={!active}
            className={cn(
              "absolute inset-0 transition-opacity duration-1000",
              active ? "z-10 opacity-100" : "pointer-events-none z-0 opacity-0",
            )}
          >
            <MediaImage
              src={item.backdrop ?? item.posterHd ?? item.poster}
              fallbackSrc={item.posterHd ?? item.poster}
              source={item.source}
              itemId={item.id}
              imdbId={item.imdbId}
              className={cn(
                "absolute inset-0 size-full object-cover object-[center_25%] transition-transform duration-[9000ms] ease-out",
                active ? "scale-105" : "scale-100",
              )}
              {...(i === 0 ? { fetchPriority: "high" as const } : { loading: "lazy" as const })}
            />
            <div className="absolute inset-0 bg-hero-left" />
            <div className="absolute inset-0 bg-hero-bottom" />
            <div className="relative flex h-full max-w-3xl flex-col justify-end gap-3 px-4 pb-20 pt-20 sm:gap-4 sm:px-8 sm:pb-24 lg:px-12">
              <span className={cn("text-xs font-bold uppercase tracking-[0.3em]", meta.colorClass)}>
                {localizedMeta?.label ?? meta.label}
              </span>
              <h1
                className={cn(
                  "font-display text-3xl font-bold leading-[1.05] sm:text-6xl sm:leading-[1.02]",
                  active && "animate-fade-up",
                )}
              >
                {item.title}
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                {item.rating ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-gold">
                    <Star className="size-4 fill-current" /> {item.rating.toFixed(1)}
                  </span>
                ) : null}
                {item.year && <span>{item.year}</span>}
                {item.genres.slice(0, 3).map((g) => (
                  <span
                    key={g}
                    className="rounded-full border border-foreground/15 bg-foreground/5 px-2.5 py-0.5 text-xs text-foreground/85"
                  >
                    {g}
                  </span>
                ))}
              </div>
              <p className="line-clamp-3 max-w-xl text-sm leading-relaxed text-foreground/80 sm:text-base">
                {item.description}
              </p>
              <div className="flex flex-wrap gap-2.5 pt-2 sm:gap-3">
                <HeroWatchLink item={item} />
                {item.mediaType === "movie" && <DownloadButton item={item} />}
                <WatchlistButton item={item} />
                <Button variant="glass" size="xl" onClick={() => open(item)}>
                  <Info /> {t("common.moreInfo")}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
      {items.length > 1 && (
        <div className="absolute bottom-5 right-3 z-20 flex items-center gap-1.5 sm:bottom-8 sm:right-8 sm:gap-2 lg:right-12">
          <button
            type="button"
            data-testid="hero-prev-button"
            aria-label={t("hero.prevSlide")}
            onClick={goToPrev}
            className="inline-flex size-9 items-center justify-center rounded-full border border-foreground/15 bg-scrim/70 text-foreground/85 backdrop-blur-md transition hover:border-cerulean/60 hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </button>
          <div className="flex items-center gap-1.5 sm:gap-2">
            {items.map((item, i) => (
              <button
                key={item.key}
                type="button"
                aria-label={`Show ${item.title}`}
                aria-current={i === safeIndex ? "true" : undefined}
                onClick={() => setIndex(i)}
                className="flex min-h-[44px] items-center px-1 sm:min-h-6 sm:px-0"
              >
                <span
                  className={cn(
                    "block h-1.5 rounded-full transition-all",
                    i === safeIndex
                      ? "w-8 bg-brand-gradient"
                      : "w-3 bg-foreground/30 hover:bg-foreground/60",
                  )}
                />
              </button>
            ))}
          </div>
          <button
            type="button"
            data-testid="hero-next-button"
            aria-label={t("hero.nextSlide")}
            onClick={goToNext}
            className="inline-flex size-9 items-center justify-center rounded-full border border-foreground/15 bg-scrim/70 text-foreground/85 backdrop-blur-md transition hover:border-cerulean/60 hover:text-foreground"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
      )}
    </section>
  );
}

export function HeroSkeleton() {
  return (
    <div className="relative h-[78vh] min-h-[520px] w-full skeleton-shimmer">
      <div className="absolute inset-0 bg-hero-bottom" />
    </div>
  );
}
