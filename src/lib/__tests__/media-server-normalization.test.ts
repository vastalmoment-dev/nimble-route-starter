import { describe, expect, it } from "vitest";
import {
  buildMediaServerLanguageTabs,
  detectMediaServerLangTag,
  filterMediaServersByLanguage,
  normalizeMediaServers,
} from "@/components/watch/server-defaults";

describe("Non-anime media server normalization and language pill grouping", () => {
  it("normalizes mixed direct .m3u8/.mp4 streams and backup iframe embeds into structured Server 1..N pills", () => {
    const servers = normalizeMediaServers({
      sources: [
        {
          url: "/api/media/hls?id=hollywood_vrh1",
          type: "hls",
          label: "Server 1 · English",
          lang: "English",
          provider: "SHADOW HD",
          subtitles: [{ url: "/api/media/sub?ref=abc", lang: "en", label: "English" }],
        },
        {
          url: "/api/media/segment?token=mp4_tok",
          type: "mp4",
          label: "Server 2 · Multi",
          lang: "Multi",
          provider: "SHADOW MP4",
        },
      ],
      embedFallbacks: [
        { label: "bingeapi.st", url: "https://bingeapi.st/embed/movie/693134" },
        { label: "frembed.one · VF/VOSTFR", url: "https://frembed.one/api/film.php?id=693134" },
        { label: "primesrc.me", url: "https://primesrc.me/embed/movie?tmdb=693134" },
      ],
      siteLang: "en",
      section: "hollywood",
    });

    expect(servers).toHaveLength(5);

    // Direct stream servers precede embed backups with stream-* IDs and clean language tags
    expect(servers[0]).toMatchObject({
      id: "stream-0",
      number: 1,
      label: "Server 1",
      displayLabel: "Server 1 · EN",
      provider: "SHADOW HD",
      kind: "stream",
      streamUrl: "/api/media/hls?id=hollywood_vrh1",
      streamType: "hls",
      langTag: "EN",
      langGroup: "en",
      available: true,
    });
    expect(servers[1]).toMatchObject({
      id: "stream-1",
      number: 2,
      label: "Server 2",
      displayLabel: "Server 2 · Multi",
      provider: "SHADOW MP4",
      kind: "stream",
      streamUrl: "/api/media/segment?token=mp4_tok",
      streamType: "mp4",
      langTag: "Multi",
      langGroup: "multi",
      available: true,
    });

    // Embed backup servers are cleanly numbered and preserve provider + language hints
    expect(servers[2]).toMatchObject({
      id: "embed-0",
      number: 3,
      label: "Server 3",
      displayLabel: "Server 3 · EN",
      kind: "embed",
      embedUrl: "https://bingeapi.st/embed/movie/693134",
      embedIndex: 0,
      langTag: "EN",
      langGroup: "en",
      downloadUrl: null,
    });
    expect(servers[3]).toMatchObject({
      id: "embed-1",
      number: 4,
      label: "Server 4",
      displayLabel: "Server 4 · VOSTFR",
      kind: "embed",
      embedUrl: "https://frembed.one/api/film.php?id=693134",
      embedIndex: 1,
      langTag: "VOSTFR",
      langGroup: "fr",
      downloadUrl: null,
    });
    expect(servers[4]).toMatchObject({
      id: "embed-2",
      number: 5,
      label: "Server 5",
      displayLabel: "Server 5 · EN",
      kind: "embed",
      embedUrl: "https://primesrc.me/embed/movie?tmdb=693134",
    });
  });

  it("detects EN, FR, VF, VOSTFR, Multi, and Original regional language tags for K-Dramas, Bollywood, Tollywood, and French streams", () => {
    expect(detectMediaServerLangTag("French", { siteLang: "fr" })).toEqual({
      tag: "FR",
      group: "fr",
    });
    expect(detectMediaServerLangTag("VF", { siteLang: "fr" })).toEqual({
      tag: "VF",
      group: "fr",
    });
    expect(detectMediaServerLangTag("Server 2 · VOSTFR", { siteLang: "fr" })).toEqual({
      tag: "VOSTFR",
      group: "fr",
    });
    expect(detectMediaServerLangTag("frembed.one", { siteLang: "fr" })).toEqual({
      tag: "FR",
      group: "fr",
    });
    expect(detectMediaServerLangTag("Korean", { section: "k-dramas", siteLang: "en" })).toEqual({
      tag: "Original",
      group: "original",
    });
    expect(detectMediaServerLangTag("Hindi", { section: "bollywood", siteLang: "en" })).toEqual({
      tag: "Original",
      group: "original",
    });
    expect(detectMediaServerLangTag("Telugu", { section: "tollywood", siteLang: "en" })).toEqual({
      tag: "Original",
      group: "original",
    });
    expect(detectMediaServerLangTag("Multi Audio", { siteLang: "en" })).toEqual({
      tag: "Multi",
      group: "multi",
    });
    expect(
      detectMediaServerLangTag("", {
        titleLang: "ko",
        section: "k-dramas",
        kind: "stream",
        siteLang: "en",
      }),
    ).toEqual({
      tag: "Original",
      group: "original",
    });
  });

  it("builds localized language filter tabs when multiple language groups exist and filters servers accurately", () => {
    const servers = normalizeMediaServers({
      sources: [
        {
          url: "/api/media/hls?id=kdrama_orig",
          type: "hls",
          label: "Server 1 · Korean",
          lang: "Korean",
        },
        { url: "/api/media/hls?id=kdrama_fr", type: "hls", label: "Server 2 · VF", lang: "French" },
        {
          url: "/api/media/hls?id=kdrama_en",
          type: "hls",
          label: "Server 3 · English",
          lang: "English",
        },
      ],
      embedFallbacks: [
        { label: "frembed.one · VOSTFR", url: "https://frembed.one/api/serie.php?id=1&sa=1&epi=1" },
      ],
      siteLang: "fr",
      section: "k-dramas",
    });

    const tabs = buildMediaServerLanguageTabs(servers, "fr");
    expect(tabs.map((t) => t.id)).toEqual(["all", "fr", "en", "original"]);
    expect(tabs[0]).toMatchObject({ id: "all", label: "Tous les serveurs", count: 4 });

    expect(filterMediaServersByLanguage(servers, "all")).toHaveLength(4);
    expect(filterMediaServersByLanguage(servers, "fr").map((s) => s.id)).toEqual([
      "stream-1",
      "embed-0",
    ]);
    expect(filterMediaServersByLanguage(servers, "en").map((s) => s.id)).toEqual(["stream-2"]);
    expect(filterMediaServersByLanguage(servers, "original").map((s) => s.id)).toEqual([
      "stream-0",
    ]);
  });

  it("uses fallbackStreamUrl when sources array is empty and returns empty array when nothing is playable", () => {
    const fallbackOnly = normalizeMediaServers({
      fallbackStreamUrl: "https://cdn.example.net/nollywood/movie.mp4",
      fallbackStreamType: "mp4",
      defaultProvider: "SHADOW Direct",
      siteLang: "en",
      section: "nollywood",
    });
    expect(fallbackOnly).toHaveLength(1);
    expect(fallbackOnly[0]).toMatchObject({
      id: "stream-0",
      label: "Server 1",
      displayLabel: "Server 1 · EN",
      kind: "stream",
      streamUrl: "https://cdn.example.net/nollywood/movie.mp4",
      streamType: "mp4",
      langTag: "EN",
    });

    const empty = normalizeMediaServers({
      sources: [],
      embedFallbacks: [],
      fallbackStreamUrl: null,
      siteLang: "en",
    });
    expect(empty).toEqual([]);
  });
});
