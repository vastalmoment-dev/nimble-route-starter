/// <reference lib="webworker" />

import type { ResolvedStream } from "@/lib/stream/resolver";
import { runChunkedDownload } from "./chunk-engine";

export type DownloadWorkerInbound =
  | {
      type: "start";
      jobId: string;
      stream: ResolvedStream;
      filename: string;
      includeSubtitles?: boolean | undefined;
      audio?: "sub" | "dub" | undefined;
      lang?: "en" | "fr" | undefined;
      initialThrottled?: boolean | undefined;
      initialPlaying?: boolean | undefined;
    }
  | { type: "throttle"; throttled: boolean }
  | { type: "playing"; playing: boolean }
  | { type: "abort" };

export type DownloadWorkerOutbound =
  | { type: "progress"; fraction: number }
  | { type: "retry"; attempt: number; message: string }
  | {
      type: "done";
      result: {
        blob: Blob;
        ext: string;
        mimeType: string;
        subtitleVtt: string | null;
        nativeUri?: string | undefined;
      };
    }
  | { type: "error"; message: string; aborted: boolean };

const controller = new AbortController();
let throttled = false;
let activelyPlaying = false;
const resumeWaiters = new Set<() => void>();

async function waitWhileThrottled(signal?: AbortSignal): Promise<void> {
  if (!throttled) return;
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      resumeWaiters.delete(onResume);
      signal?.removeEventListener("abort", onAbort);
    };
    const onResume = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    resumeWaiters.add(onResume);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

self.addEventListener("message", (event: MessageEvent<DownloadWorkerInbound>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "throttle") {
    throttled = msg.throttled;
    if (!throttled) {
      for (const wake of resumeWaiters) wake();
      resumeWaiters.clear();
    }
    return;
  }

  if (msg.type === "playing") {
    activelyPlaying = msg.playing;
    return;
  }

  if (msg.type === "abort") {
    controller.abort();
    for (const wake of resumeWaiters) wake();
    resumeWaiters.clear();
    return;
  }

  if (msg.type === "start") {
    throttled = Boolean(msg.initialThrottled);
    activelyPlaying = Boolean(msg.initialPlaying);
    void runChunkedDownload(msg.stream, {
      jobId: msg.jobId,
      filename: msg.filename,
      includeSubtitles: msg.includeSubtitles,
      audio: msg.audio,
      lang: msg.lang,
      signal: controller.signal,
      waitIfThrottled: waitWhileThrottled,
      isActivelyPlaying: () => activelyPlaying,
      onProgress: (fraction) => {
        self.postMessage({ type: "progress", fraction } satisfies DownloadWorkerOutbound);
      },
      onRetry: (attempt, error) => {
        self.postMessage({
          type: "retry",
          attempt,
          message: error.message,
        } satisfies DownloadWorkerOutbound);
      },
    })
      .then((result) => {
        self.postMessage({ type: "done", result } satisfies DownloadWorkerOutbound);
      })
      .catch((err) => {
        const aborted = controller.signal.aborted;
        const message = err instanceof Error ? err.message : "Download failed";
        self.postMessage({ type: "error", message, aborted } satisfies DownloadWorkerOutbound);
      });
  }
});
