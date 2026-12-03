import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadButton } from "@/components/media/DownloadButton";
import { DownloadsTray } from "@/components/media/DownloadsTray";
import { runChunkedDownload } from "@/lib/download/chunk-engine";
import { downloadStream } from "@/lib/download/downloader";
import { offlineLibrary } from "@/lib/download/offline-db";
import { downloads } from "@/lib/download/store";
import { siteLanguage } from "@/lib/i18n/language";
import { playbackBufferMonitor } from "@/lib/player/buffer-monitor";
import { resolveAnimeHeavenStream } from "@/lib/stream/animeheaven.server";
import { handleMangaProxyRequest } from "@/lib/manga/manga-proxy";
import { fetchMangaChaptersList } from "@/lib/manga/mangadex";

const { mockGetAnimeHeavenDownloadStream } = vi.hoisted(() => ({
  mockGetAnimeHeavenDownloadStream: vi.fn(),
}));

vi.mock("@/lib/stream/animeheaven.functions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stream/animeheaven.functions")>();
  return {
    ...actual,
    getAnimeHeavenDownloadStream: vi.fn(
      (opts: {
        data: Parameters<
          typeof import("@/lib/stream/animeheaven.server").resolveAnimeHeavenStream
        >[0];
      }) => mockGetAnimeHeavenDownloadStream(opts),
    ),
  };
});

function createMinimalValidMp4Bytes(): Uint8Array<ArrayBuffer> {
  const mkBox = (type: string, body: Uint8Array): Uint8Array<ArrayBuffer> => {
    const out = new Uint8Array(8 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
  };
  const concat = (...parts: Uint8Array[]) => {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  };

  const mvhdBody = new Uint8Array(100);
  new DataView(mvhdBody.buffer).setUint32(12, 1000);
  new DataView(mvhdBody.buffer).setUint32(16, 5000);
  const mvhd = mkBox("mvhd", mvhdBody);
  const tkhdBody = new Uint8Array(84);
  new DataView(tkhdBody.buffer).setUint32(12, 1);
  new DataView(tkhdBody.buffer).setUint32(20, 5000);
  const trak = mkBox("trak", mkBox("tkhd", tkhdBody));
  const moov = mkBox("moov", concat(mvhd, trak));
  const ftyp = mkBox("ftyp", new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));
  const mdat = mkBox("mdat", new Uint8Array([0, 0, 0, 1]));
  return concat(ftyp, moov, mdat);
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("AnimeHeaven Sub + Subtitles download routing, fallback, worker safety, and active playback throttle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    siteLanguage.set("en");
    playbackBufferMonitor.reset();
    downloads.resetForTest();
    mockGetAnimeHeavenDownloadStream.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    playbackBufferMonitor.reset();
    downloads.resetForTest();
  });

  it("renders Sub + Subtitles vs Standard download options and routes Sub + Subtitles through AnimeHeaven in browser without /api/proxy-download", async () => {
    const mp4Bytes = createMinimalValidMp4Bytes();
    const vttText = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nAnimeHeaven Sub Line\n";
    const requestedUrls: string[] = [];

    mockGetAnimeHeavenDownloadStream.mockResolvedValue({
      ok: true,
      streamUrl: "https://ah-cdn.example.net/video/dandadan-ep1.mp4",
      type: "mp4",
      provider: "AnimeHeaven",
      browserDirect: true,
      headers: { Referer: "https://animeheaven.me/" },
      subtitles: [
        {
          url: "https://ah-cdn.example.net/subs/dandadan-ep1.vtt",
          lang: "en",
          label: "English",
        },
      ],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      if (url === "https://ah-cdn.example.net/video/dandadan-ep1.mp4") {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url === "https://ah-cdn.example.net/subs/dandadan-ep1.vtt") {
        return new Response(vttText, {
          status: 200,
          headers: { "content-type": "text/vtt" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const saveSpy = vi.spyOn(offlineLibrary, "save").mockResolvedValue(true);

    render(
      <DownloadButton
        item={{
          source: "anilist",
          id: "171018",
          title: "Dandadan",
          section: "anime",
        }}
        episode={1}
        season={1}
        audio="sub"
        preferredStream={{
          url: "https://other-provider.example.net/default-ep1.mp4",
          type: "mp4",
          provider: "SHADOW Core",
          isDemo: false,
        }}
        streamAvailable={true}
      />,
    );

    fireEvent.click(screen.getByTestId("watch-download-button"));
    expect(screen.getByTestId("download-options-menu")).toBeInTheDocument();
    expect(screen.getByTestId("download-option-sub-subs").textContent).toContain("Sub + Subtitles");
    expect(screen.getByTestId("download-option-standard").textContent).toContain(
      "Standard / No Subtitles",
    );

    fireEvent.click(screen.getByTestId("download-option-sub-subs"));

    await waitFor(() => {
      const job = downloads.snapshot().find((j) => j.downloadMode === "sub-subs");
      expect(job?.status).toBe("done");
    });

    expect(mockGetAnimeHeavenDownloadStream).toHaveBeenCalledTimes(1);
    expect(requestedUrls).toContain("https://ah-cdn.example.net/video/dandadan-ep1.mp4");
    expect(requestedUrls).toContain("https://ah-cdn.example.net/subs/dandadan-ep1.vtt");
    // Browser-direct worker download NEVER proxies full video files through Cloudflare server
    expect(requestedUrls.some((u) => u.includes("/api/proxy-download"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/media/download"))).toBe(false);

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const savedEntry = saveSpy.mock.calls[0]![0];
    expect(savedEntry.includeSubtitles).toBe(true);
    expect(savedEntry.subtitleVtt).toContain("AnimeHeaven Sub Line");
  });

  it("keeps Standard / No Subtitles using the default download resolver and source untouched", async () => {
    const mp4Bytes = createMinimalValidMp4Bytes();
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      if (url.includes("/api/proxy-download")) {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    render(
      <DownloadButton
        item={{
          source: "anilist",
          id: "21",
          title: "One Piece",
          section: "anime",
        }}
        episode={5}
        season={1}
        audio="dub"
        preferredStream={{
          url: "https://default-cdn.example.net/op-ep5-dub.mp4",
          type: "mp4",
          provider: "SHADOW Nova",
          isDemo: false,
        }}
        streamAvailable={true}
      />,
    );

    fireEvent.click(screen.getByTestId("watch-download-button"));
    expect(screen.getByTestId("download-option-standard").textContent).toContain("Standard / Dub");

    fireEvent.click(screen.getByTestId("download-option-standard"));

    await waitFor(() => {
      const job = downloads.snapshot().find((j) => j.downloadMode === "standard");
      expect(job?.status).toBe("done");
    });

    expect(mockGetAnimeHeavenDownloadStream).not.toHaveBeenCalled();
    expect(
      requestedUrls.some(
        (u) =>
          u.includes("/api/proxy-download") &&
          u.includes(encodeURIComponent("https://default-cdn.example.net/op-ep5-dub.mp4")),
      ),
    ).toBe(true);
  });

  it("shows clean AnimeHeaven error in DownloadsTray + toast and falls back cleanly to Standard download without disturbing playback", async () => {
    const mp4Bytes = createMinimalValidMp4Bytes();
    const toastErrSpy = vi.spyOn(toast, "error");

    mockGetAnimeHeavenDownloadStream.mockResolvedValue({
      ok: false,
      streamUrl: null,
      type: "mp4",
      provider: "AnimeHeaven",
      browserDirect: true,
      subtitles: [],
      error: "AnimeHeaven source is unavailable for this title.",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/api/proxy-download")) {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const { RouterProvider, createMemoryHistory, createRootRoute, createRouter } =
      await import("@tanstack/react-router");
    const rootRoute = createRootRoute({
      component: () => (
        <>
          <DownloadButton
            item={{
              source: "anilist",
              id: "991",
              title: "Bleach",
              section: "anime",
            }}
            episode={3}
            season={1}
            audio="sub"
            preferredStream={{
              url: "https://default-cdn.example.net/bleach-ep3.mp4",
              type: "mp4",
              provider: "SHADOW Default",
              isDemo: false,
            }}
            streamAvailable={true}
          />
          <DownloadsTray />
        </>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();

    render(<RouterProvider router={router} />);

    fireEvent.click(screen.getByTestId("watch-download-button"));
    fireEvent.click(screen.getByTestId("download-option-sub-subs"));

    const fallbackBtn = await screen.findByTestId("downloads-fallback-standard");
    expect(fallbackBtn).toBeInTheDocument();
    expect(toastErrSpy).toHaveBeenCalled();

    const failedJob = downloads.snapshot()[0];
    expect(failedJob?.status).toBe("error");
    expect(failedJob?.fallbackAvailable).toBe(true);
    expect(failedJob?.recoverable).toBe(false);

    // Click fallback -> runs default standard download cleanly
    fireEvent.click(fallbackBtn);

    await waitFor(() => {
      const stdJob = downloads.snapshot().find((j) => j.downloadMode === "standard");
      expect(stdJob?.status).toBe("done");
    });
  });

  it("throttles active downloads to 1 segment at a time with >= 250ms spacing when VideoPlayer is actively playing", async () => {
    const fetchTimestamps: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const playlist = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:6",
      "#EXTINF:5.0,",
      "https://ah-cdn.example.net/seg0.ts",
      "#EXTINF:5.0,",
      "https://ah-cdn.example.net/seg1.ts",
      "#EXTINF:5.0,",
      "https://ah-cdn.example.net/seg2.ts",
      "#EXT-X-ENDLIST",
    ].join("\n");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.endsWith("master.m3u8")) {
        return new Response(playlist, {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (/seg\d\.ts$/.test(url)) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        fetchTimestamps.push(Date.now());
        await new Promise((r) => setTimeout(r, 10));
        inFlight -= 1;
        return new Response(new Uint8Array([0x47, 0x40, 0x00, 0x10]), {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    playbackBufferMonitor.report({
      active: true,
      playing: true,
      waiting: false,
      currentTime: 10,
      bufferedEnd: 40,
      bufferAheadSeconds: 30,
    });

    const result = await downloadStream(
      {
        url: "https://ah-cdn.example.net/master.m3u8",
        type: "hls",
        provider: "AnimeHeaven",
        isDemo: false,
        browserDirect: true,
      },
      {
        filename: "throttle_test",
        skipSaveFile: true,
      },
    );

    expect(result.blob.size).toBeGreaterThan(0);
    expect(maxInFlight).toBe(1);
    expect(fetchTimestamps.length).toBe(3);
    expect(fetchTimestamps[1]! - fetchTimestamps[0]!).toBeGreaterThanOrEqual(230);
    expect(fetchTimestamps[2]! - fetchTimestamps[1]!).toBeGreaterThanOrEqual(230);
  });

  it("resolveAnimeHeavenStream extracts direct MP4 + VTT subtitle track and rejects < 2MB stub placeholders", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("animeheaven.me/search.php")) {
        return new Response(`<a href="anime.php?id=dandadan-99">Dan Da Dan</a>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("animeheaven.me/anime.php")) {
        return new Response(`<a onclick="gate('abc123')" href="gate.php">Episode 1</a>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("animeheaven.me/gate.php")) {
        return new Response(
          `<video controls>
            <source src="https://ax.animeheaven.me/stub.mp4" type="video/mp4" />
            <source src="https://ax.animeheaven.me/full-ep1.mp4" type="video/mp4" />
            <track kind="subtitles" srclang="en" label="English" src="https://ax.animeheaven.me/ep1-en.vtt" />
          </video>`,
          { status: 200, headers: { "content-type": "text/html" } },
        );
      }
      if (url === "https://ax.animeheaven.me/stub.mp4") {
        return new Response(new Uint8Array([0]), {
          status: 206,
          headers: { "content-range": "bytes 0-0/88000", "content-type": "video/mp4" },
        });
      }
      if (url === "https://ax.animeheaven.me/full-ep1.mp4") {
        return new Response(new Uint8Array([0]), {
          status: 206,
          headers: { "content-range": "bytes 0-0/145000000", "content-type": "video/mp4" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const resolved = await resolveAnimeHeavenStream({
      episode: 1,
      lang: "en",
      title: "Dan Da Dan",
    });

    expect(resolved.ok).toBe(true);
    expect(resolved.browserDirect).toBe(true);
    expect(resolved.streamUrl).toBe("https://ax.animeheaven.me/full-ep1.mp4");
    expect(resolved.subtitles).toEqual([
      {
        url: "https://ax.animeheaven.me/ep1-en.vtt",
        lang: "en",
        label: "English",
      },
    ]);
  });

  it("never proxies direct MP4 fetches in runChunkedDownload when browserDirect is true", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      return new Response(createMinimalValidMp4Bytes(), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    });

    const res = await runChunkedDownload(
      {
        url: "https://ax.animeheaven.me/direct-ep.mp4",
        type: "mp4",
        provider: "AnimeHeaven",
        isDemo: false,
        browserDirect: true,
      },
      { filename: "direct_ep", includeSubtitles: false },
    );

    expect(res.blob.size).toBeGreaterThan(0);
    expect(requestedUrls).toEqual(["https://ax.animeheaven.me/direct-ep.mp4"]);
  });

  it("preserves existing manga module exports untouched", () => {
    expect(typeof handleMangaProxyRequest).toBe("function");
    expect(typeof fetchMangaChaptersList).toBe("function");
  });
});
