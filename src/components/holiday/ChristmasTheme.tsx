import { X } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import "./christmas.css";

const WELCOME_SESSION_KEY = "shadow:christmas-welcome-played";
const DISMISS_STORAGE_KEY = "shadow:christmas-dismissed";
const INTRO_ACTIVE_SELECTOR = ".intro-root";

// Lightweight deterministic snow dots — 30 GPU-composited dots, zero JS animation loops.
const SNOW_DOTS = Array.from({ length: 30 }, (_, i) => {
  const left = ((i * 37 + 7) % 96) + 2;
  const size = 3 + (i % 4); // 3px–6px crisp visible snow dots
  const duration = 9 + ((i * 3) % 8); // 9s–16s
  const delay = -((i * 1.4) % 13);
  const drift = (i % 2 === 0 ? 1 : -1) * (14 + ((i * 5) % 20));
  const opacity = 0.45 + (i % 4) * 0.12; // 0.45–0.81
  return { left, size, duration, delay, drift, opacity };
});

function SantaSleighSvg() {
  return (
    <svg
      viewBox="0 0 280 86"
      fill="none"
      aria-hidden="true"
      className="h-16 w-auto drop-shadow-[0_4px_18px_rgba(251,191,36,0.45)] sm:h-24"
    >
      {/* Twinkling stardust trail behind sleigh */}
      <circle cx="14" cy="60" r="2.5" fill="#FDE68A" opacity="0.85" />
      <circle cx="28" cy="54" r="2" fill="#FCA5A5" opacity="0.75" />
      <circle cx="40" cy="64" r="2.8" fill="#FCD34D" opacity="0.9" />
      <path
        d="M8 62 C 30 60, 48 56, 62 56"
        stroke="url(#christmas-trail-grad)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeDasharray="3 5"
      />

      {/* Sleigh runners */}
      <path
        d="M54 68 C 72 72, 110 72, 126 66 C 132 64, 136 58, 132 54"
        stroke="#FBBF24"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path d="M72 68 L74 58 M108 68 L108 58" stroke="#F59E0B" strokeWidth="2.5" />

      {/* Sleigh body */}
      <path
        d="M56 42 C 62 56, 70 60, 114 60 C 122 60, 128 50, 122 40 C 114 42, 108 48, 96 48 L68 48 C 62 48, 58 44, 56 42 Z"
        fill="#DC2626"
        stroke="#FBBF24"
        strokeWidth="1.8"
      />

      {/* Gift sack & wrapped present inside sleigh */}
      <circle cx="76" cy="41" r="9" fill="#92400E" />
      <rect x="64" y="37" width="10" height="9" rx="1.5" fill="#10B981" />
      <path d="M69 37 V46 M64 41.5 H74" stroke="#FDE047" strokeWidth="1.2" />

      {/* Santa Claus */}
      <circle cx="98" cy="40" r="8" fill="#EF4444" />
      {/* Santa beard & face */}
      <circle cx="99" cy="29" r="5" fill="#FDE68A" />
      <path d="M94 30 C 95 37, 103 37, 104 30 Z" fill="#FFFFFF" />
      {/* Santa hat */}
      <path d="M94 26 C 95 19, 104 19, 107 23 L103 26 Z" fill="#DC2626" />
      <rect x="93.5" y="25" width="10.5" height="2.6" rx="1.3" fill="#FFFFFF" />
      <circle cx="107.5" cy="23.5" r="1.8" fill="#FFFFFF" />
      {/* Waving arm */}
      <path d="M104 38 L113 29" stroke="#DC2626" strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="114" cy="28.5" r="2" fill="#FFFFFF" />

      {/* Reins */}
      <path
        d="M122 44 C 148 48, 174 44, 198 40 C 218 37, 236 34, 246 32"
        stroke="#FCD34D"
        strokeWidth="1.2"
        opacity="0.85"
      />

      {/* Rear Reindeer */}
      <g transform="translate(174, 26)">
        <ellipse cx="18" cy="18" rx="12" ry="6.5" fill="#78350F" />
        <path d="M26 15 L31 6 L37 7" stroke="#78350F" strokeWidth="4.5" strokeLinecap="round" />
        <path
          d="M31 6 L29 0 M31 6 L34 1"
          stroke="#FBBF24"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M10 22 L4 32 M14 23 L12 33 M24 23 L26 33 M27 21 L35 29"
          stroke="#78350F"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </g>

      {/* Lead Reindeer (Rudolph) */}
      <g transform="translate(224, 20)">
        <ellipse cx="18" cy="18" rx="12.5" ry="6.8" fill="#92400E" />
        <path d="M27 15 L32 6 L39 7.5" stroke="#92400E" strokeWidth="4.5" strokeLinecap="round" />
        <path
          d="M32 6 L29 -1 M32 6 L36 0"
          stroke="#FCD34D"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M10 22 L3 31 M15 23 L13 33 M25 23 L27 33 M28 21 L37 28"
          stroke="#92400E"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        {/* Glowing red nose */}
        <circle cx="40.5" cy="7.5" r="2.8" fill="#EF4444" />
        <circle cx="40.5" cy="7.5" r="5.5" fill="#EF4444" opacity="0.4" />
      </g>

      <defs>
        <linearGradient id="christmas-trail-grad" x1="8" y1="62" x2="62" y2="56">
          <stop offset="0%" stopColor="#FDE68A" stopOpacity="0" />
          <stop offset="100%" stopColor="#FDE68A" stopOpacity="0.95" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function FestiveTreeSvg() {
  return (
    <svg viewBox="0 0 48 54" fill="none" aria-hidden="true" className="christmas-tree-svg size-10">
      {/* Top star */}
      <path
        d="M24 2 L25.8 6.4 L30.5 6.8 L26.9 9.9 L28 14.5 L24 12 L20 14.5 L21.1 9.9 L17.5 6.8 L22.2 6.4 Z"
        fill="#FACC15"
        className="christmas-star-twinkle"
      />
      {/* Tree tiers */}
      <path d="M24 11 L35 24 H13 Z" fill="#15803D" />
      <path d="M24 18 L39 34 H9 Z" fill="#166534" />
      <path d="M24 26 L42 44 H6 Z" fill="#14532D" />
      {/* Subtle snow highlights on branches */}
      <path d="M16 24 L24 14 L32 24" stroke="#E0F2FE" strokeWidth="1.2" strokeOpacity="0.5" />
      <path d="M12 34 L24 21 L36 34" stroke="#E0F2FE" strokeWidth="1.2" strokeOpacity="0.45" />
      {/* Trunk */}
      <rect x="20.5" y="44" width="7" height="7" rx="1.2" fill="#78350F" />
      {/* Ornaments */}
      <circle cx="24" cy="19" r="1.8" fill="#F87171" className="christmas-light-a" />
      <circle cx="19" cy="28" r="1.9" fill="#FBBF24" className="christmas-light-b" />
      <circle cx="29" cy="29" r="1.9" fill="#38BDF8" className="christmas-light-a" />
      <circle cx="15" cy="39" r="2" fill="#F87171" className="christmas-light-b" />
      <circle cx="24" cy="37" r="2" fill="#FDE047" className="christmas-light-a" />
      <circle cx="33" cy="39" r="2" fill="#F472B6" className="christmas-light-b" />
    </svg>
  );
}

/**
 * Isolated, temporary December holiday theme.
 * Delete `/src/components/holiday/` and its single mount inside `src/routes/__root.tsx`
 * after December to cleanly remove every holiday asset, CSS keyframe, and behavior.
 */
export function ChristmasTheme({ pauseSnow = false }: { pauseSnow?: boolean } = {}) {
  const [mounted, setMounted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [showWelcome, setShowWelcome] = useState(false);
  const [welcomeReady, setWelcomeReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    let isDismissed = false;
    try {
      isDismissed = localStorage.getItem(DISMISS_STORAGE_KEY) === "1";
    } catch {
      /* storage unavailable */
    }

    if (isDismissed) {
      setDismissed(true);
      setMounted(true);
      return;
    }

    let alreadyPlayed = false;
    try {
      alreadyPlayed = sessionStorage.getItem(WELCOME_SESSION_KEY) === "1";
    } catch {
      /* storage unavailable */
    }

    setMounted(true);

    if (alreadyPlayed) {
      setShowWelcome(false);
      return;
    }

    setShowWelcome(true);
    // If the site's startup intro screen is actively covering the viewport, wait for it to fade.
    const hasIntroOverlay =
      typeof document !== "undefined" && Boolean(document.querySelector(INTRO_ACTIVE_SELECTOR));
    const startDelay = hasIntroOverlay ? 3600 : 120;

    const startTimer = setTimeout(() => {
      try {
        // Persist session flag only when the Santa flight actually begins so StrictMode
        // double-effect mounts never skip the welcome animation prematurely.
        sessionStorage.setItem(WELCOME_SESSION_KEY, "1");
      } catch {
        /* ignore */
      }
      setWelcomeReady(true);
    }, startDelay);

    const endTimer = setTimeout(() => {
      setShowWelcome(false);
    }, startDelay + 5500);

    return () => {
      clearTimeout(startTimer);
      clearTimeout(endTimer);
    };
  }, []);

  useEffect(() => {
    const onFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => document.removeEventListener("fullscreenchange", onFullscreen);
  }, []);

  const handleDismiss = () => {
    try {
      localStorage.setItem(DISMISS_STORAGE_KEY, "1");
    } catch {
      /* ignore */
    }
    setShowWelcome(false);
    setDismissed(true);
  };

  if (!mounted || dismissed || isFullscreen) {
    return null;
  }

  return (
    <>
      {/* Subtle GPU-accelerated falling snow dots — strictly pointer-events-none, paused while watching */}
      {!pauseSnow && (
        <div
          data-testid="christmas-snow"
          aria-hidden="true"
          className="christmas-snow-container pointer-events-none"
        >
          {SNOW_DOTS.map((dot, idx) => (
            <span
              key={idx}
              className="christmas-snowflake"
              style={
                {
                  left: `${dot.left}%`,
                  width: `${dot.size}px`,
                  height: `${dot.size}px`,
                  "--snow-duration": `${dot.duration}s`,
                  "--snow-delay": `${dot.delay}s`,
                  "--snow-drift": `${dot.drift}px`,
                  "--snow-opacity": dot.opacity,
                } as CSSProperties
              }
            />
          ))}
        </div>
      )}

      {/* Once-per-session Santa & Sleigh welcome flight + glowing Merry Christmas message */}
      {showWelcome && welcomeReady && (
        <div
          data-testid="christmas-welcome"
          role="presentation"
          aria-hidden="true"
          className="christmas-welcome-layer pointer-events-none"
        >
          <div className="christmas-sleigh-runner">
            <SantaSleighSvg />
          </div>
          <div className="christmas-greeting-banner">
            <span className="font-display text-3xl font-bold tracking-wide text-amber-200 sm:text-5xl">
              Merry Christmas!
            </span>
          </div>
        </div>
      )}

      {/* Persistent compact top-right Christmas tree (appears cleanly after welcome completes) */}
      {!showWelcome && (
        <div
          data-testid="christmas-tree-badge"
          title="Happy Holidays"
          className="christmas-tree-widget flex items-center justify-center rounded-xl border border-emerald-400/25 bg-zinc-950/80 p-1.5 shadow-[0_8px_24px_rgba(0,0,0,0.55)] backdrop-blur-md"
        >
          <FestiveTreeSvg />
          <button
            type="button"
            data-testid="christmas-dismiss-btn"
            onClick={handleDismiss}
            aria-label="Hide Christmas decorations"
            title="Hide Christmas decorations"
            className="absolute -right-2 -top-2 flex size-5 items-center justify-center rounded-full border border-white/25 bg-zinc-900 text-zinc-200 shadow-sm transition after:absolute after:-inset-2 after:content-[''] hover:border-red-400 hover:bg-red-600 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
          >
            <X className="size-3" />
          </button>
        </div>
      )}
    </>
  );
}
