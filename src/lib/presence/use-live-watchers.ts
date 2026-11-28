import { useEffect, useState } from "react";

const HEARTBEAT_INTERVAL_MS = 10_000;

let tabSessionId: string | null = null;
let mountSeqCounter = 0;

function getTabSessionId(): string {
  if (typeof window === "undefined") return "ssr-session";
  if (tabSessionId) return tabSessionId;
  tabSessionId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return tabSessionId;
}

export function useLiveWatchers(showKey: string | null | undefined): number | null {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!showKey || typeof window === "undefined") {
      setCount(null);
      return;
    }

    const sessionId = getTabSessionId();
    const mountSeq = ++mountSeqCounter;
    let cancelled = false;
    let left = false;
    let channel: BroadcastChannel | null = null;

    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(`shadow:presence:${showKey}`);
      } catch {
        channel = null;
      }
    }

    const sendHeartbeat = async () => {
      if (cancelled) return;
      try {
        const res = await fetch("/api/presence", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ showKey, sessionId, action: "heartbeat", seq: mountSeq }),
        });
        if (!res.ok) return;
        const json = (await res.json()) as { ok?: boolean; count?: number };
        if (!cancelled && json.ok && typeof json.count === "number") {
          setCount(json.count);
        }
      } catch {
        /* ignore transient offline heartbeat */
      }
    };

    const sendLeave = () => {
      if (left) return;
      left = true;
      const payload = JSON.stringify({ showKey, sessionId, action: "leave", seq: mountSeq });
      try {
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          const sent = navigator.sendBeacon(
            "/api/presence",
            new Blob([payload], { type: "application/json" }),
          );
          if (sent) return;
        }
      } catch {
        /* fallback to keepalive fetch */
      }
      try {
        void fetch("/api/presence", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: payload,
          keepalive: true,
        }).catch(() => {
          /* ignore network/relative-URL teardown errors */
        });
      } catch {
        /* ignore */
      }
    };

    if (channel) {
      channel.onmessage = () => {
        void sendHeartbeat();
      };
      try {
        channel.postMessage({ type: "join", sessionId });
      } catch {
        /* ignore */
      }
    }

    void sendHeartbeat();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void sendHeartbeat();
      }
    }, HEARTBEAT_INTERVAL_MS);

    const onVisibility = () => {
      if (!document.hidden) void sendHeartbeat();
    };
    const onPageHide = () => {
      sendLeave();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      if (channel) {
        try {
          channel.postMessage({ type: "leave", sessionId });
          channel.close();
        } catch {
          /* ignore */
        }
      }
      sendLeave();
    };
  }, [showKey]);

  return count;
}
