import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  computeLiveSectionCatalog,
  NON_ANIME_SECTIONS,
  searchLiveMediaCatalog,
} from "./live-catalog";
import type { MediaItem, SectionCatalog } from "./types";

const EDGE_CACHE = "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

function applyEdgeCacheHeader() {
  try {
    setResponseHeader("Cache-Control", EDGE_CACHE);
  } catch {
    /* ignore outside HTTP context */
  }
}

export const getLiveSectionCatalog = createServerFn({ method: "GET" })
  .inputValidator((input) =>
    z
      .object({
        section: z.enum(NON_ANIME_SECTIONS),
        lang: z.enum(["en", "fr"]).default("en"),
      })
      .parse(input),
  )
  .handler(async ({ data }): Promise<SectionCatalog> => {
    applyEdgeCacheHeader();
    return computeLiveSectionCatalog(data.section, data.lang);
  });

export const searchMediaCatalog = createServerFn({ method: "GET" })
  .inputValidator((input) =>
    z
      .object({
        q: z.string().min(1).max(200),
      })
      .parse(input),
  )
  .handler(async ({ data }): Promise<MediaItem[]> => {
    applyEdgeCacheHeader();
    return searchLiveMediaCatalog(data.q);
  });
