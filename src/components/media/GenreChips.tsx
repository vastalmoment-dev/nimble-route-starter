import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GENRE_CHIPS, type GenreChipId } from "@/lib/catalog/genres";
import { translateGenreChip, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function GenreChips({
  value,
  onChange,
  className,
}: {
  value: GenreChipId[];
  onChange: (next: GenreChipId[]) => void;
  className?: string;
}) {
  const { lang, t } = useT();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const syncScrollState = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    syncScrollState();
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncScrollState());
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncScrollState, lang]);

  const scrollByStep = (direction: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    const step = Math.max(180, Math.round(el.clientWidth * 0.6));
    el.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  const chip = (active: boolean) =>
    cn(
      "inline-flex min-h-[44px] shrink-0 snap-start items-center whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium transition sm:min-h-0 sm:py-1.5",
      active
        ? "border-transparent bg-brand-gradient text-foreground shadow-glow"
        : "border-foreground/10 bg-surface/70 text-muted-foreground backdrop-blur hover:border-foreground/25 hover:text-foreground",
    );

  return (
    <div className={cn("relative", className)}>
      {canScrollLeft && (
        <button
          type="button"
          aria-label={t("genre.scrollLeft")}
          onClick={() => scrollByStep(-1)}
          className="absolute -left-2 top-1/2 z-10 hidden size-8 -translate-y-1/2 items-center justify-center rounded-full border border-foreground/15 bg-scrim/85 text-foreground shadow-card backdrop-blur transition hover:border-cerulean/50 sm:inline-flex"
        >
          <ChevronLeft className="size-4" />
        </button>
      )}
      <div
        ref={scrollerRef}
        role="toolbar"
        aria-label={t("genre.filterAria")}
        onScroll={syncScrollState}
        className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-2 overflow-x-auto scroll-smooth px-4 sm:mx-0 sm:px-0"
      >
        <button
          type="button"
          aria-pressed={value.length === 0}
          className={chip(value.length === 0)}
          onClick={() => onChange([])}
        >
          {t("common.all")}
        </button>
        {GENRE_CHIPS.map((g) => {
          const active = value.includes(g.id);
          return (
            <button
              key={g.id}
              type="button"
              aria-pressed={active}
              className={chip(active)}
              onClick={() => onChange(active ? value.filter((v) => v !== g.id) : [...value, g.id])}
            >
              {translateGenreChip(g.id, lang)}
            </button>
          );
        })}
      </div>
      {canScrollRight && (
        <button
          type="button"
          aria-label={t("genre.scrollRight")}
          onClick={() => scrollByStep(1)}
          className="absolute -right-2 top-1/2 z-10 hidden size-8 -translate-y-1/2 items-center justify-center rounded-full border border-foreground/15 bg-scrim/85 text-foreground shadow-card backdrop-blur transition hover:border-cerulean/50 sm:inline-flex"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </div>
  );
}
