import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { RouteFallback } from "@/components/layout/RouteFallback";

const LazyMoodPage = lazy(() =>
  import("@/components/media/MoodPage").then((m) => ({ default: m.MoodPage })),
);

function MoodRoutePage() {
  return (
    <Suspense fallback={<RouteFallback label="Loading Discover by Mood…" />}>
      <LazyMoodPage />
    </Suspense>
  );
}

export const Route = createFileRoute("/mood")({
  head: () => ({
    meta: [
      { title: "Discover by Mood — SHADOW" },
      {
        name: "description",
        content:
          "Browse SHADOW by mood and genre across anime, K-dramas, Hollywood, Bollywood, Tollywood, Nollywood, and cartoons.",
      },
      { property: "og:title", content: "Discover by Mood — SHADOW" },
      {
        property: "og:description",
        content: "Explore anime, series, and movies filtered by mood and section on SHADOW.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: MoodRoutePage,
});
