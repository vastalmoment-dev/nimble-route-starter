import { DOWNLOAD_BUFFER_MIN_SECONDS, playbackBufferMonitor } from "@/lib/player/buffer-monitor";
import type { ResolvedStream } from "@/lib/stream/resolver";
import { runChunkedDownload } from "./chunk-engine";
import type { DownloadWorkerInbound, DownloadWorkerOutbound } from "./download.worker";
import { saveDeviceDownload } from "./offline-db";

export interface DownloadOptions {
  jobId?: string | undefined;
  filename: string;
  includeSubtitles?: boolean | undefined;
  audio?: "sub" | "dub" | undefined;
  lang?: "en" | "fr" | undefined;
  skipSaveFile?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((fraction: number) => void) | undefined;
  onRetry?: ((attempt: number, error: Error) => void) | undefined;
  onThrottleChange?: ((throttled: boolean) => void) | undefined;
  disableWorker?: boolean | undefined;
}

export interface DownloadedMediaResult {
  blob: Blob;
  ext: string;
  mimeType: string;
  subtitleVtt: string | null;
  nativeUri?: string | undefined;
}

function saveBlob(blob: Blob, filename: string) {
  void saveDeviceDownload(blob, filename);
}

export function safeFilename(name: string) {
  return (
    name
      .replace(/[^\p{L}\p{N}\-_. ]+/gu, "")
      .replace(/\s+/g, "_")
      .slice(0, 80) || "shadow_video"
  );
}

function downloadViaWorker(
  stream: ResolvedStream,
  opts: DownloadOptions,
  jobId: string,
): Promise<DownloadedMediaResult> {
  return new Promise<DownloadedMediaResult>((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL("./download.worker.ts", import.meta.url), { type: "module" });
    } catch {
      void runInlineDownload(stream, opts, jobId).then(resolve, reject);
      return;
    }

    let settled = false;
    let startedProgress = false;
    let lastThrottled = playbackBufferMonitor.isStreamingStarved(DOWNLOAD_BUFFER_MIN_SECONDS);
    let lastPlaying = playbackBufferMonitor.isActivelyPlaying();
    opts.onThrottleChange?.(lastThrottled);

    const unsubscribeMonitor = playbackBufferMonitor.subscribe(() => {
      const next = playbackBufferMonitor.isStreamingStarved(DOWNLOAD_BUFFER_MIN_SECONDS);
      if (next !== lastThrottled) {
        lastThrottled = next;
        opts.onThrottleChange?.(next);
        try {
          worker.postMessage({ type: "throttle", throttled: next } satisfies DownloadWorkerInbound);
        } catch {
          /* ignore */
        }
      }
      const nextPlaying = playbackBufferMonitor.isActivelyPlaying();
      if (nextPlaying !== lastPlaying) {
        lastPlaying = nextPlaying;
        try {
          worker.postMessage({
            type: "playing",
            playing: nextPlaying,
          } satisfies DownloadWorkerInbound);
        } catch {
          /* ignore */
        }
      }
    });

    const cleanup = () => {
      unsubscribeMonitor();
      opts.signal?.removeEventListener("abort", onAbort);
      opts.onThrottleChange?.(false);
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        worker.postMessage({ type: "abort" } satisfies DownloadWorkerInbound);
      } catch {
        /* ignore */
      }
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };

    opts.signal?.addEventListener("abort", onAbort, { once: true });

    worker.addEventListener("message", (event: MessageEvent<DownloadWorkerOutbound>) => {
      const msg = event.data;
      if (!msg || settled) return;
      if (msg.type === "progress") {
        startedProgress = true;
        opts.onProgress?.(msg.fraction);
      } else if (msg.type === "retry") {
        startedProgress = true;
        opts.onRetry?.(msg.attempt, new Error(msg.message));
      } else if (msg.type === "done") {
        settled = true;
        cleanup();
        resolve(msg.result);
      } else if (msg.type === "error") {
        settled = true;
        cleanup();
        if (msg.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
        } else {
          reject(new Error(msg.message));
        }
      }
    });

    worker.addEventListener("error", () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!startedProgress) {
        void runInlineDownload(stream, opts, jobId).then(resolve, reject);
      } else {
        reject(new Error("Background download worker stopped unexpectedly."));
      }
    });

    worker.postMessage({
      type: "start",
      jobId,
      stream,
      filename: opts.filename,
      includeSubtitles: opts.includeSubtitles,
      audio: opts.audio,
      lang: opts.lang,
      initialThrottled: lastThrottled,
      initialPlaying: lastPlaying,
    } satisfies DownloadWorkerInbound);
  });
}

async function runInlineDownload(
  stream: ResolvedStream,
  opts: DownloadOptions,
  jobId: string,
): Promise<DownloadedMediaResult> {
  let lastThrottled = playbackBufferMonitor.isStreamingStarved(DOWNLOAD_BUFFER_MIN_SECONDS);
  if (lastThrottled) opts.onThrottleChange?.(true);

  const unsubscribe = playbackBufferMonitor.subscribe(() => {
    const next = playbackBufferMonitor.isStreamingStarved(DOWNLOAD_BUFFER_MIN_SECONDS);
    if (next !== lastThrottled) {
      lastThrottled = next;
      opts.onThrottleChange?.(next);
    }
  });

  try {
    return await runChunkedDownload(stream, {
      jobId,
      filename: opts.filename,
      includeSubtitles: opts.includeSubtitles,
      audio: opts.audio,
      lang: opts.lang,
      signal: opts.signal,
      waitIfThrottled: async (signal) => {
        const throttled = playbackBufferMonitor.isStreamingStarved(DOWNLOAD_BUFFER_MIN_SECONDS);
        if (throttled !== lastThrottled) {
          lastThrottled = throttled;
          opts.onThrottleChange?.(throttled);
        }
        await playbackBufferMonitor.waitUntilHealthy(DOWNLOAD_BUFFER_MIN_SECONDS, signal);
        if (lastThrottled) {
          lastThrottled = false;
          opts.onThrottleChange?.(false);
        }
      },
      isActivelyPlaying: () => playbackBufferMonitor.isActivelyPlaying(),
      onProgress: opts.onProgress,
      onRetry: opts.onRetry,
    });
  } finally {
    unsubscribe();
    if (lastThrottled) opts.onThrottleChange?.(false);
  }
}

export async function downloadStream(
  stream: ResolvedStream,
  opts: DownloadOptions,
): Promise<DownloadedMediaResult> {
  const jobId =
    opts.jobId ?? `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  const result =
    typeof Worker !== "undefined" && !opts.disableWorker
      ? await downloadViaWorker(stream, opts, jobId)
      : await runInlineDownload(stream, opts, jobId);

  if (!opts.skipSaveFile && !result.nativeUri) {
    saveBlob(result.blob, `${opts.filename}.${result.ext}`);
  }
  return result;
}
