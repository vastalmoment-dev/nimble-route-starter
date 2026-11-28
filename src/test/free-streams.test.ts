import { describe, expect, it, vi } from "vitest";
import { getFreeDetail, getFreeSectionItems, getOfficialEpisodeStream } from "@/lib/catalog/free-streams";
import { isDirectVideo, youtubeEmbedId } from "@/lib/stream/custom-streams";
import { endpointResolver, inferStreamType } from "@/lib/stream/resolver";

describe("Non-YouTube stream catalog and API resolver", () => {
  it("provides direct .mp4 streams for Hollywood and Cartoons without YouTube embeds", () => {
    for (const section of ["hollywood", "cartoons"] as const) {
      const items = getFreeSectionItems(section);
      expect(items.length).toBeGreaterThanOrEqual(8);
      for (const item of items) {
        expect(item.poster).toBeTruthy();
        expect(item.videoStreamUrl).toMatch(/^https:\/\/archive\.org\/download\/.*\.mp4$/);
      }
    }
  });

  it("keeps Bollywood and Tollywood catalog items ready without YouTube stream URLs", () => {
    for (const section of ["bollywood", "tollywood"] as const) {
      const items = getFreeSectionItems(section);
      expect(items.length).toBeGreaterThanOrEqual(8);
      for (const item of items) {
        expect(item.poster).toBeTruthy();
        expect(item.videoStreamUrl).toBeNull();
      }
    }
  });

  it("resolves direct .mp4 streams for Hollywood movies and multi-episode cartoon series", () => {
    const movie = getFreeDetail("night-of-the-living-dead");
    expect(movie?.episodes).toHaveLength(1);
    expect(movie?.episodes[0]?.videoStreamUrl).toContain(".mp4");
    expect(isDirectVideo(movie!.episodes[0]!.videoStreamUrl!)).toBe(true);

    const superman = getFreeDetail("superman-1941-series");
    expect(superman?.episodes.length).toBeGreaterThanOrEqual(5);
    const ep1 = getOfficialEpisodeStream("archive", "superman-1941-series", 1);
    const ep3 = getOfficialEpisodeStream("archive", "superman-1941-series", 3);
    expect(ep1).toContain(".mp4");
    expect(ep3).toContain(".mp4");
    expect(ep1).not.toBe(ep3);
  });

  it("supports embed, hls, and mp4 responses from endpointResolver", async () => {
    expect(inferStreamType("https://cdn.example.com/video.mp4")).toBe("mp4");
    expect(inferStreamType("https://cdn.example.com/playlist.m3u8")).toBe("hls");
    expect(inferStreamType("https://player.example.com/embed/123")).toBe("embed");
    expect(youtubeEmbedId("https://www.youtube-nocookie.com/embed/9CGih4gMRlk")).toBe("9CGih4gMRlk");

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: "https://player.example.com/e/123?s=1&e=2", type: "embed", provider: "Partner Stream" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const resolver = endpointResolver("https://api.example.com/resolve");
    const resolved = await resolver.resolve({
      source: "anilist",
      id: "94",
      episode: 2,
      season: 1,
      section: "anime",
      mediaType: "tv",
      title: "Gundam SEED DESTINY",
      year: 2004,
    });

    expect(resolved).toEqual({
      url: "https://player.example.com/e/123?s=1&e=2",
      type: "embed",
      provider: "Partner Stream",
      isDemo: false,
    });
    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).toContain("source=anilist");
    expect(calledUrl).toContain("id=94");
    expect(calledUrl).toContain("episode=2");
    expect(calledUrl).toContain("season=1");
    expect(calledUrl).toContain("section=anime");
    vi.unstubAllGlobals();
  });
});
