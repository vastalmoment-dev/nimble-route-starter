import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { AnimeHeavenInputSchema, type AnimeHeavenStreamResult } from "./animeheaven.server";

export const getAnimeHeavenDownloadStream = createServerFn({ method: "GET" })
  .inputValidator((input) => AnimeHeavenInputSchema.parse(input))
  .handler(async ({ data }): Promise<AnimeHeavenStreamResult> => {
    try {
      setResponseHeader("Cache-Control", "no-store");
    } catch {
      /* ignore outside HTTP request context */
    }
    const { resolveAnimeHeavenStream } = await import("./animeheaven.server");
    return resolveAnimeHeavenStream(data);
  });
