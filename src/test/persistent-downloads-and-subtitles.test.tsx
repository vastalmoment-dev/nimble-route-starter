import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadButton } from "@/components/media/DownloadButton";
import { downloadStream } from "@/lib/download/downloader";
import { embedSubtitlesInMp4 } from "@/lib/download/mp4-subs";
import { offlineLibrary } from "@/lib/download/offline-db";
import { downloads } from "@/lib/download/store";
import { playbackBufferMonitor } from "@/lib/player/buffer-monitor";

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer().then((ab) => new Uint8Array(ab));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function makeIsoBox(type: string, ...parts: Uint8Array[]): Uint8Array {
  let len = 8;
  for (const p of parts) len += p.byteLength;
  const out = new Uint8Array(len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let cursor = 8;
  for (const p of parts) {
    out.set(p, cursor);
    cursor += p.byteLength;
  }
  return out;
}

function buildMinimalValidMp4(): Uint8Array {
  const ftyp = makeIsoBox("ftyp", new TextEncoder().encode("isom\x00\x00\x02\x00isommp41"));
  const mvhdPayload = new Uint8Array(100);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(16, 1000, false);
  mvhdView.setUint32(20, 10_000, false);
  mvhdView.setUint32(96, 2, false);
  const mvhd = makeIsoBox("mvhd", mvhdPayload);

  const tkhdPayload = new Uint8Array(84);
  const tkhdView = new DataView(tkhdPayload.buffer);
  tkhdView.setUint32(12, 1, false);
  tkhdView.setUint32(20, 10_000, false);
  tkhdView.setUint32(76, 1920 << 16, false);
  tkhdView.setUint32(80, 1080 << 16, false);
  const tkhd = makeIsoBox("tkhd", tkhdPayload);

  const stco = makeIsoBox("stco", new Uint8Array(12));
  const stbl = makeIsoBox("stbl", stco);
  const minf = makeIsoBox("minf", stbl);
  const mdia = makeIsoBox("mdia", minf);
  const videoTrak = makeIsoBox("trak", tkhd, mdia);

  const moov = makeIsoBox("moov", mvhd, videoTrak);
  const mdat = makeIsoBox("mdat", new Uint8Array([0x11, 0x22, 0x33, 0x44]));

  const origMdatDataOffset = ftyp.byteLength + moov.byteLength + 8;
  const patchedMoov = new Uint8Array(moov);
  const moovStr = new TextDecoder("latin1").decode(patchedMoov);
  const stcoIdx = moovStr.indexOf("stco");
  new DataView(patchedMoov.buffer).setUint32(stcoIdx + 12, origMdatDataOffset, false);

  const full = new Uint8Array(ftyp.byteLength + patchedMoov.byteLength + mdat.byteLength);
  full.set(ftyp, 0);
  full.set(patchedMoov, ftyp.byteLength);
  full.set(mdat, ftyp.byteLength + patchedMoov.byteLength);
  return full;
}

describe("Persistent unstoppable downloads across reload, background tabs, and same-origin glitches", () => {
  beforeEach(() => {
    window.localStorage.clear();
    downloads.resetForTest();
  });

  afterEach(() => {
    downloads.resetForTest();
    playbackBufferMonitor.reset();
    vi.restoreAllMocks();
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });

  it("ignores playback buffer throttling while browser tab is backgrounded", () => {
    playbackBufferMonitor.report({
      active: true,
      playing: true,
      bufferAheadSeconds: 2,
    });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    expect(playbackBufferMonitor.isStreamingStarved(10)).toBe(true);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    expect(playbackBufferMonitor.isStreamingStarved(10)).toBe(false);
  });

  it("treats same-origin /api/proxy-download TypeError glitches as recoverable instead of failing permanently", async () => {
    const mp4 = buildMinimalValidMp4();
    let attempts = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.startsWith("/api/proxy-download")) {
        attempts += 1;
        if (attempts === 1) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(new Uint8Array(mp4), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response("", { status: 404 });
    });

    const retries: number[] = [];
    const res = await downloadStream(
      {
        url: "https://cdn.example.net/ep1.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
      },
      {
        filename: "Recoverable_Ep1",
        skipSaveFile: true,
        onRetry: (n) => retries.push(n),
      },
    );

    expect(attempts).toBe(2);
    expect(retries).toEqual([1]);
    expect(res.blob.size).toBe(mp4.byteLength);
  });

  it("persists active downloads to localStorage and auto-resumes unfinished non-cancelled jobs after site reload", async () => {
    const mp4 = buildMinimalValidMp4();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shadow-resume-mock");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const persistedJobId = "anilist:101:1:3:sub:en:subs";
    const cancelledJobId = "anilist:101:1:4:sub:en:nosubs";

    // Simulate state saved on disk when user left the site mid-download
    window.localStorage.setItem(
      "shadow:download-queue:v1",
      JSON.stringify({
        version: 1,
        jobs: [
          {
            id: persistedJobId,
            offlineId: "anilist:101:s1:e3:sub:en:subs",
            title: "Solo Leveling — Ep 3 (SUB + Subs in video)",
            status: "downloading",
            progress: 0.45,
            includeSubtitles: true,
          },
          {
            id: cancelledJobId,
            offlineId: "anilist:101:s1:e4:sub:en:nosubs",
            title: "Solo Leveling — Ep 4 (SUB · No Subs)",
            status: "cancelled",
            progress: 0.2,
            includeSubtitles: false,
          },
        ],
        requests: {
          [persistedJobId]: {
            source: "anilist",
            id: "101",
            episode: 3,
            season: 1,
            title: "Solo Leveling",
            audio: "sub",
            includeSubtitles: true,
            lang: "en",
            isAnime: true,
            preferredStream: {
              url: "https://cdn.example.net/solo-ep3.mp4",
              type: "mp4",
              provider: "SHADOW",
              isDemo: false,
              subtitles: [
                { url: "https://cdn.example.net/solo-ep3.vtt", lang: "en", label: "English" },
              ],
            },
          },
          [cancelledJobId]: {
            source: "anilist",
            id: "101",
            episode: 4,
            season: 1,
            title: "Solo Leveling",
            audio: "sub",
            includeSubtitles: false,
            lang: "en",
            isAnime: true,
            preferredStream: {
              url: "https://cdn.example.net/solo-ep4.mp4",
              type: "mp4",
              provider: "SHADOW",
              isDemo: false,
            },
          },
        },
        cancelledIds: [cancelledJobId],
      }),
    );

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      requestedUrls.push(url);
      const decoded = decodeURIComponent(url);
      if (url.startsWith("/api/proxy-download") && decoded.includes("solo-ep3.mp4")) {
        return new Response(new Uint8Array(mp4), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.startsWith("/api/proxy-download") && decoded.includes("solo-ep3.vtt")) {
        return new Response("WEBVTT\n\n00:00:00.500 --> 00:00:02.000\nArise.\n", { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    await downloads.hydrate();

    await waitFor(() => {
      const resumed = downloads.snapshot().find((j) => j.id === persistedJobId);
      expect(resumed?.status).toBe("done");
    });

    const cancelled = downloads.snapshot().find((j) => j.id === cancelledJobId);
    expect(cancelled?.status).toBe("cancelled");
    expect(requestedUrls.some((u) => decodeURIComponent(u).includes("solo-ep4.mp4"))).toBe(false);
  });

  it("only stops an in-flight download when explicitly cancelled by the user", async () => {
    let fetchStarted = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      if (url.startsWith("/api/proxy-download")) {
        fetchStarted = true;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return new Response("", { status: 404 });
    });

    const startPromise = downloads.start({
      source: "anilist",
      id: "202",
      episode: 1,
      season: 1,
      title: "Cancel Test Anime",
      audio: "sub",
      includeSubtitles: false,
      lang: "en",
      isAnime: true,
      preferredStream: {
        url: "https://cdn.example.net/cancel-test.mp4",
        type: "mp4",
        provider: "SHADOW",
        isDemo: false,
      },
    });

    await waitFor(() => expect(fetchStarted).toBe(true));

    const jobId = "anilist:202:1:1:sub:en:nosubs";
    downloads.cancel(jobId);
    await startPromise;

    const job = downloads.snapshot().find((j) => j.id === jobId);
    expect(job?.status).toBe("cancelled");
    const persistedRaw = window.localStorage.getItem("shadow:download-queue:v1") ?? "";
    expect(persistedRaw).toContain(`"cancelledIds":["${jobId}"]`);
  });
});

describe("Download With Subtitles vs Without Subtitles separation & ASS/overlapping cue fidelity", () => {
  beforeEach(() => {
    window.localStorage.clear();
    downloads.resetForTest();
  });

  afterEach(() => {
    downloads.resetForTest();
    vi.restoreAllMocks();
  });

  it("keeps simultaneous ASS/VTT dialogue cues intact when embedding tx3g subtitles into MP4", () => {
    const mp4 = buildMinimalValidMp4();
    const vtt = [
      "WEBVTT",
      "",
      "00:00:01.000 --> 00:00:04.000",
      "Top sign translation",
      "",
      "00:00:01.020 --> 00:00:03.500",
      "Main character dialogue",
      "",
    ].join("\n");

    const muxed = embedSubtitlesInMp4(mp4, vtt, "en");
    const ascii = new TextDecoder("latin1").decode(muxed);
    expect(ascii).toContain("tx3g");
    expect(ascii).toContain("Top sign translation");
    expect(ascii).toContain("Main character dialogue");
  });

  it("handles Without Subtitles (zero sub fetch, no tx3g) and With Subtitles (ASS conversion + tx3g) cleanly", async () => {
    const mp4 = buildMinimalValidMp4();
    const fetchedUrls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      const decoded = decodeURIComponent(url);
      fetchedUrls.push(decoded);
      if (url.startsWith("/api/proxy-download") && decoded.includes("ep9.mp4")) {
        return new Response(new Uint8Array(mp4), {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }
      if (url.startsWith("/api/proxy-download") && decoded.includes("ep9-full.ass")) {
        const ass = [
          "[Script Info]",
          "[Events]",
          "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hero speech!",
        ].join("\n");
        return new Response(ass, { status: 200 });
      }
      return new Response("", { status: 404 });
    });

    const streamSpec = {
      url: "https://cdn.example.net/ep9.mp4",
      type: "mp4" as const,
      provider: "SHADOW",
      isDemo: false,
      subtitles: [
        {
          url: "https://cdn.example.net/ep9-sprite.vtt",
          lang: "en",
          kind: "thumbnails",
          label: "Thumbnails",
        },
        { url: "https://cdn.example.net/ep9-full.ass", lang: "en", label: "English (Full)" },
      ],
    };

    // 1) Without Subtitles
    const noSubRes = await downloadStream(streamSpec, {
      filename: "Anime_Ep9_NoSub",
      includeSubtitles: false,
      lang: "en",
      skipSaveFile: true,
    });
    expect(noSubRes.subtitleVtt).toBeNull();
    expect(fetchedUrls.some((u) => u.includes("ep9-full.ass"))).toBe(false);
    expect(new TextDecoder("latin1").decode(await readBlobBytes(noSubRes.blob))).not.toContain(
      "tx3g",
    );

    // 2) With Subtitles (ignores sprite thumbnails, converts ASS -> WEBVTT, embeds tx3g)
    const subRes = await downloadStream(streamSpec, {
      filename: "Anime_Ep9_WithSub",
      includeSubtitles: true,
      lang: "en",
      skipSaveFile: true,
    });
    expect(subRes.subtitleVtt).toContain("WEBVTT");
    expect(subRes.subtitleVtt).toContain("Hero speech!");
    expect(fetchedUrls.some((u) => u.includes("ep9-sprite.vtt"))).toBe(false);
    const subAscii = new TextDecoder("latin1").decode(await readBlobBytes(subRes.blob));
    expect(subAscii).toContain("tx3g");
    expect(subAscii).toContain("Hero speech!");
  });

  it("tracks separate offline IDs and DownloadButton labels for With Subtitles vs Without Subtitles", () => {
    const idNoSub = offlineLibrary.buildId({
      source: "anilist",
      id: "555",
      season: 1,
      episode: 2,
      audio: "sub",
      lang: "en",
      includeSubtitles: false,
    });
    const idWithSub = offlineLibrary.buildId({
      source: "anilist",
      id: "555",
      season: 1,
      episode: 2,
      audio: "sub",
      lang: "en",
      includeSubtitles: true,
    });
    expect(idNoSub).toBe("anilist:555:s1:e2:sub:en:nosubs");
    expect(idWithSub).toBe("anilist:555:s1:e2:sub:en:subs");
    expect(idNoSub).not.toBe(idWithSub);

    const item = {
      source: "anilist" as const,
      id: "555",
      title: "Test Anime",
      section: "anime" as const,
    };

    const { rerender } = render(
      <DownloadButton item={item} episode={2} season={1} audio="sub" includeSubtitles={false} />,
    );
    expect(screen.getByTestId("watch-download-button").textContent).not.toContain("+ Subs");

    rerender(
      <DownloadButton item={item} episode={2} season={1} audio="sub" includeSubtitles={true} />,
    );
    expect(screen.getByTestId("watch-download-button").textContent).toContain("+ Subs");
  });
});
