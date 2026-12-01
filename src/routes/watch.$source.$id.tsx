import { createFileRoute, notFound } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { z } from "zod";
import type { Source } from "@/lib/catalog/types";

const SOURCES: Source[] = ["anilist", "tvmaze", "tmdb", "cinemeta"];

const LazyWatchPage = lazy(() =>
  import("@/components/player/WatchPage").then((m) => ({ default: m.WatchPage })),
);

function WatchRouteSkeleton() {
  return (
    <div
      data-testid="watch-route-skeleton"
      className="fixed inset-0 z-50 flex flex-col bg-scrim px-3 py-4 sm:px-6"
    >
      <div className="mb-3 flex h-10 items-center justify-between gap-3">
        <div className="h-9 w-44 rounded-full skeleton-shimmer" />
        <div className="h-9 w-28 rounded-full skeleton-shimmer" />
      </div>
      <div className="mx-auto aspect-video w-full max-w-6xl overflow-hidden rounded-xl border border-foreground/10 skeleton-shimmer" />
    </div>
  );
}

function WatchRoutePage() {
  const { source, id } = Route.useParams();
  const search = Route.useSearch();
  return (
    <Suspense fallback={<WatchRouteSkeleton />}>
      <LazyWatchPage
        source={source as Source}
        id={id}
        ep={search.ep}
        season={search.season}
        audio={search.audio}
        offlineId={search.offline}
      />
    </Suspense>
  );
}

export const Route = createFileRoute("/watch/$source/$id")({
  validateSearch: z.object({
    ep: z.coerce.number().int().min(1).catch(1).optional(),
    season: z.coerce.number().int().min(1).catch(1).optional(),
    audio: z.enum(["sub", "dub"]).catch("sub").optional(),
    offline: z.string().optional(),
  }),
  beforeLoad: ({ params }) => {
    if (!SOURCES.includes(params.source as Source)) throw notFound();
  },
  head: () => ({
    meta: [
      { title: "Watch — SHADOW" },
      { name: "description", content: "Stream full movies, shows and anime on SHADOW." },
      { property: "og:title", content: "Watch — SHADOW" },
      {
        property: "og:description",
        content: "Stream full movies, cartoons and anime episodes on SHADOW.",
      },
      { property: "og:type", content: "video.other" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: WatchRoutePage,
});
