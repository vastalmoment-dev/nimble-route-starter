import { afterEach, describe, expect, it, vi } from "vitest";
import { isAnimeItem } from "@/lib/catalog/anime-bridge";
import { resolveAnimeStream } from "@/lib/stream/anilast.server";
import { resolveFrenchAnimeProviders } from "@/lib/stream/anime-fr";
import { resolveAnimoTvSlashOrgMirrors } from "@/lib/stream/animotvslash";
import { isPlausibleMediaTitleMatch, resolveImdbByTitle } from "@/lib/stream/media.functions";

vi.mock("@consumet/extensions/dist/extractors/megacloud.js", () => ({
  default: class MockMegaCloud {
    async extract() {
      return {
        sources: [
          {
            url: "https://cdn.example.net/noble-reincarnation-ep1.m3u8",
            isM3U8: true,
            quality: "1080p",
          },
        ],
        subtitles: [],
        headers: { Referer: "https://megacloud.blog/" },
      };
    }
  },
}));

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Noble Reincarnation & Anime/Show Exact Matching + French Playback Guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recognizes Japanese animation items regardless of English/French language labels", () => {
    expect(
      isAnimeItem({
        source: "tmdb",
        section: "cartoons",
        genres: ["Animation", "Fantasy"],
        language: "ja",
      }),
    ).toBe(true);
    expect(
      isAnimeItem({
        source: "cinemeta",
        section: "hollywood",
        genres: ["Animation"],
        language: "Japonais",
      }),
    ).toBe(true);
    expect(
      isAnimeItem({
        source: "tmdb",
        section: "hollywood",
        genres: ["Drama", "Action"],
        language: "en",
      }),
    ).toBe(false);
  });

  it("rejects partial single-word Hollywood movie collisions in title matching and IMDb resolution", async () => {
    const variants = ["Noble Reincarnation"];

    expect(isPlausibleMediaTitleMatch("The Noble", variants)).toBe(false);
    expect(isPlausibleMediaTitleMatch("Reincarnation", variants)).toBe(false);
    expect(isPlausibleMediaTitleMatch("Reincarnation of a Swordsman", variants)).toBe(false);
    expect(isPlausibleMediaTitleMatch("Noble House", variants)).toBe(false);
    expect(isPlausibleMediaTitleMatch("Noble Reincarnation: Born Blessed", variants)).toBe(true);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("cinemeta.st/catalog/movie/top/search=")) {
        return new Response(
          JSON.stringify({
            metas: [
              { id: "tt0455782", name: "Reincarnation", year: 2005 },
              { id: "tt1234567", name: "The Noble", year: 2019 },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("suggestion.media-imdb.com")) {
        return new Response(
          JSON.stringify({
            d: [{ id: "tt0455782", l: "Reincarnation", qid: "movie", y: 2005 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const resolved = await resolveImdbByTitle("Noble Reincarnation", "movie");
    expect(resolved).toBeNull();
  });

  it("rejects misleading partial hits across French anime providers and AnimoTvSlash", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("anime-sama.") && url.includes("catalogue")) {
        return new Response(
          `<a href="https://anime-sama.si/catalogue/reincarnation-strongest-exorcist/">
            <h1 class="card-title">The Reincarnation of the Strongest Exorcist in Another World</h1>
          </a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("vostfree.")) {
        return new Response(
          `<div class="search-poster"><a href="/123-reincarnation-movie.html">Reincarnation</a></div>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("voiranime.")) {
        return new Response(`<a href="https://v6.voiranime.com/anime/the-noble/">The Noble</a>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("french-anime.")) {
        return new Response(
          `<a class="mov-t" href="https://french-anime.com/animes/99-noble-house.html">Noble House</a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("animotvslash.org")) {
        return new Response(
          `<a href="https://animotvslash.org/reincarnation-2005-movie/">Reincarnation 2005</a>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      return new Response("", { status: 404 });
    });

    const frResult = await resolveFrenchAnimeProviders({
      titles: ["Noble Reincarnation"],
      episode: 1,
      season: 1,
      variant: "vostfr",
      isMovie: false,
    });

    expect(frResult.animeSama).toHaveLength(0);
    expect(frResult.vostfree).toHaveLength(0);
    expect(frResult.voiranime).toHaveLength(0);
    expect(frResult.frenchAnime).toHaveLength(0);
    expect(frResult.frMirror).toHaveLength(0);

    const animoResult = await resolveAnimoTvSlashOrgMirrors({
      titles: ["Noble Reincarnation"],
      episode: 1,
      audio: "sub",
    });
    expect(animoResult).toHaveLength(0);
  });

  it("provides Onyx/Server-1 French backup stream + French subtitles instead of a Hollywood movie in French VOSTFR mode", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("graphql.anilist.co")) {
        return new Response(
          JSON.stringify({
            data: {
              Media: {
                id: 180001,
                idMal: 59001,
                format: "TV",
                seasonYear: 2026,
                title: {
                  english: "Noble Reincarnation",
                  romaji: "Kizoku Tensei",
                  native: "貴族転生",
                },
                synonyms: [],
                externalLinks: [],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.ani.zip")) {
        return new Response(
          JSON.stringify({
            mappings: { anilist_id: 180001, mal_id: 59001, imdb_id: "tt38910001" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/search/suggest")) {
        return new Response(
          JSON.stringify({
            html: `<a href="/watch/noble-reincarnation-19901"><span class="film-name">Noble Reincarnation</span></a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/list/19901")) {
        return new Response(
          JSON.stringify({
            html: `<a data-number="1" data-id="ep991">Ep 1</a>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/servers?episodeId=ep991")) {
        return new Response(
          JSON.stringify({
            html: `<div class="server-item" data-type="sub" data-id="srv1">HD-1</div>`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ajax/episode/sources?id=srv1")) {
        return new Response(
          JSON.stringify({
            link: "https://megaplay.buzz/stream/s-2/ep991/sub",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("megaplay.buzz/stream/s-2/ep991/sub")) {
        return new Response(
          `<html><script>var sources=[{"file":"https://cdn.example.net/noble-reincarnation-ep1.m3u8"}];</script></html>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url.includes("opensubtitles-v3.strem.io")) {
        return new Response(
          JSON.stringify({
            subtitles: [{ url: "https://subs.example.net/noble-fr.srt", lang: "fre" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("<html><body>Not found</body></html>", { status: 404 });
    });

    const res = await resolveAnimeStream({
      anilistId: "180001",
      malId: 59001,
      episode: 1,
      audio: "sub",
      lang: "fr",
      isMovie: false,
      title: "Noble Reincarnation",
      englishTitle: "Noble Reincarnation",
      romajiTitle: "Kizoku Tensei",
    });

    expect(res.ok).toBe(true);
    expect(res.streamUrl).toMatch(/^\/api\/media\/segment\?token=/);
    const tokenParam =
      new URL(`https://local.test${res.streamUrl}`).searchParams.get("token") ?? "";
    const decodedPayload = JSON.parse(
      Buffer.from(tokenParam.split(".")[0] ?? "", "base64url").toString("utf8"),
    ) as { u?: string };
    expect(decodedPayload.u).toBe("https://cdn.example.net/noble-reincarnation-ep1.m3u8");
    expect(res.hasFrenchSubtitles).toBe(true);
    expect(res.servers?.some((s) => s.id === "fr-onyx" && s.available)).toBe(true);
  });
});
