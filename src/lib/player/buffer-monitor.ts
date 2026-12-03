export interface PlaybackBufferState {
  active: boolean;
  playing: boolean;
  waiting: boolean;
  currentTime: number;
  bufferedEnd: number;
  bufferAheadSeconds: number;
}

const DEFAULT_STATE: PlaybackBufferState = {
  active: false,
  playing: false,
  waiting: false,
  currentTime: 0,
  bufferedEnd: 0,
  bufferAheadSeconds: 0,
};

let state: PlaybackBufferState = { ...DEFAULT_STATE };
const listeners = new Set<() => void>();

export function computeBufferAheadSeconds(
  buffered: Pick<TimeRanges, "length" | "start" | "end"> | null | undefined,
  currentTime: number,
): { bufferedEnd: number; bufferAheadSeconds: number } {
  if (!buffered || buffered.length === 0 || !Number.isFinite(currentTime)) {
    return { bufferedEnd: 0, bufferAheadSeconds: 0 };
  }
  const t = Math.max(0, currentTime);
  for (let i = 0; i < buffered.length; i++) {
    try {
      const start = buffered.start(i);
      const end = buffered.end(i);
      if (t >= start - 0.5 && t <= end) {
        return {
          bufferedEnd: end,
          bufferAheadSeconds: Math.max(0, end - t),
        };
      }
    } catch {
      /* ignore invalid TimeRanges index */
    }
  }
  return { bufferedEnd: 0, bufferAheadSeconds: 0 };
}

function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  }
}

export const DOWNLOAD_BUFFER_MIN_SECONDS = 10;

export const playbackBufferMonitor = {
  getState(): PlaybackBufferState {
    return state;
  },

  report(patch: Partial<PlaybackBufferState>): void {
    const next: PlaybackBufferState = { ...state, ...patch };
    if (
      next.active === state.active &&
      next.playing === state.playing &&
      next.waiting === state.waiting &&
      Math.abs(next.bufferAheadSeconds - state.bufferAheadSeconds) < 0.25 &&
      Math.abs(next.currentTime - state.currentTime) < 0.5
    ) {
      state = next;
      return;
    }
    state = next;
    emit();
  },

  reset(): void {
    state = { ...DEFAULT_STATE };
    emit();
  },

  isActivelyPlaying(): boolean {
    if (typeof document !== "undefined" && document.hidden) return false;
    return state.active && state.playing;
  },

  isStreamingStarved(minSeconds = DOWNLOAD_BUFFER_MIN_SECONDS): boolean {
    if (typeof document !== "undefined" && document.hidden) return false;
    if (!state.active || !state.playing) return false;
    return state.waiting || state.bufferAheadSeconds < minSeconds;
  },

  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  waitUntilHealthy(minSeconds = DOWNLOAD_BUFFER_MIN_SECONDS, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    if (!playbackBufferMonitor.isStreamingStarved(minSeconds)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        unsub();
        signal?.removeEventListener("abort", onAbort);
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };

      const check = () => {
        if (settled) return;
        if (signal?.aborted) {
          settled = true;
          cleanup();
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        if (!playbackBufferMonitor.isStreamingStarved(minSeconds)) {
          settled = true;
          cleanup();
          resolve();
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new DOMException("Aborted", "AbortError"));
      };

      const unsub = playbackBufferMonitor.subscribe(check);
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setInterval(check, 400);
    });
  },
};
