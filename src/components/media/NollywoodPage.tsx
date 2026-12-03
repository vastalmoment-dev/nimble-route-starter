import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { MediaCard } from "@/components/media/MediaCard";
import { sectionQuery } from "@/lib/catalog";
import { dedupe } from "@/lib/catalog/shelves";
import { type MediaItem } from "@/lib/catalog/types";
import { useT, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SectionPage } from "./SectionPage";

export type NollywoodFilterId = "all" | "movie" | "series" | "drama" | "comedy" | "action";

const NOLLYWOOD_FILTERS: { id: NollywoodFilterId; labelKey: TranslationKey }[] = [
  { id: "all", labelKey: "nollywood.filterAll" },
  { id: "movie", labelKey: "nollywood.filterMovies" },
  { id: "series", labelKey: "nollywood.filterSeries" },
  { id: "drama", labelKey: "nollywood.filterDrama" },
  { id: "comedy", labelKey: "nollywood.filterComedy" },
  { id: "action", labelKey: "nollywood.filterAction" },
];

function matchesNollywoodFilter(item: MediaItem, filter: NollywoodFilterId): boolean {
  if (filter === "all") return true;
  if (filter === "movie") return item.mediaType === "movie";
  if (filter === "series") return item.mediaType !== "movie";
  const genres = (item.genres ?? []).map((g) => g.toLowerCase());
  const hay = `${item.title} ${item.description} ${genres.join(" ")}`.toLowerCase();
  if (filter === "drama") return /\b(drama|drame|romance|family|familial)\b/.test(hay);
  if (filter === "comedy") return /\b(comedy|comédie|funny|laugh)\b/.test(hay);
  if (filter === "action") return /\b(action|crime|thriller|mystery|suspense)\b/.test(hay);
  return true;
}

export function NollywoodPage() {
  const { lang, t } = useT();
  const [filter, setFilter] = useState<NollywoodFilterId>("all");
  const { data } = useQuery(sectionQuery("nollywood", lang));

  const filteredItems = useMemo(() => {
    if (!data || filter === "all") return [];
    const pool = dedupe([...(data.items ?? []), ...data.shelves.flatMap((shelf) => shelf.items)]);
    return pool.filter((item) => matchesNollywoodFilter(item, filter));
  }, [data, filter]);

  return (
    <div>
      <SectionPage
        section="nollywood"
        renderMidShelves={() => (
          <section aria-label={t("nav.nollywood")} className="space-y-4 px-4 pt-2 sm:px-8 lg:px-12">
            <div role="group" aria-label={t("genre.filterAria")} className="flex flex-wrap gap-2">
              {NOLLYWOOD_FILTERS.map((opt) => {
                const active = filter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`nollywood-filter-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => setFilter(opt.id)}
                    className={cn(
                      "min-h-[38px] rounded-full border px-4 py-1.5 text-xs font-semibold transition sm:min-h-0",
                      active
                        ? "border-cerulean bg-brand-gradient text-primary-foreground shadow-sm"
                        : "border-foreground/10 bg-surface text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(opt.labelKey)}
                  </button>
                );
              })}
            </div>

            {filter !== "all" &&
              (filteredItems.length === 0 ? (
                <div className="rounded-2xl border border-foreground/10 bg-surface/40 px-6 py-10 text-center text-sm text-muted-foreground">
                  {t("section.emptyGenres")}
                </div>
              ) : (
                <div
                  data-testid="nollywood-filtered-grid"
                  className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
                >
                  {filteredItems.map((item) => (
                    <MediaCard key={item.key} item={item} />
                  ))}
                </div>
              ))}
          </section>
        )}
      />
    </div>
  );
}
