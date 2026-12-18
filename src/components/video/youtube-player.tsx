"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ExternalLink, Play, RotateCcw, VideoOff } from "lucide-react";
import { formatTimestamp, youtubeWatchUrl } from "@/lib/video/core";
import { cn } from "@/lib/utils";

/**
 * Click-to-load YouTube player bounded to a clip.
 *
 * Nothing loads from YouTube until the viewer presses play: no script, no
 * iframe, no cookies (youtube-nocookie host). The validated video ID and
 * absolute start/end seconds are the only things sent; no learner data.
 * Bounds are re-applied on every replay because seeking cancels the end
 * bound, and a 250 ms poll pauses at the end as a second guard. Clip bounds
 * are a convenience, not an access boundary: the full video stays reachable.
 *
 * If the API cannot load (blocked network, CSP, embedding disabled) the
 * player shows an honest fallback with a link to the exact moment.
 */

type YTPlayer = {
  loadVideoById(o: {
    videoId: string;
    startSeconds?: number;
    endSeconds?: number;
  }): void;
  cueVideoById(o: {
    videoId: string;
    startSeconds?: number;
    endSeconds?: number;
  }): void;
  seekTo(s: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  destroy(): void;
};
type YTNamespace = {
  Player: new (
    el: HTMLElement,
    opts: {
      host?: string;
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (e: { data: number }) => void;
        onError?: (e: { data: number }) => void;
      };
    },
  ) => YTPlayer;
};

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let apiPromise: Promise<YTNamespace> | null = null;
function loadApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      apiPromise = null;
      reject(new Error("timeout"));
    }, 10_000);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      window.clearTimeout(timer);
      if (window.YT) resolve(window.YT);
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    s.onerror = () => {
      window.clearTimeout(timer);
      apiPromise = null;
      reject(new Error("blocked"));
    };
    document.head.appendChild(s);
  });
  return apiPromise;
}

export type PlayerHandle = {
  /** Play [startMs, endMs) from the start, loading the player if needed. */
  playRange(startMs: number, endMs: number): void;
  /** Queue a range without playing (the play button then starts there). */
  cueRange(startMs: number, endMs: number): void;
  /** Seek within the current range (or open-ended) without autoplay changes. */
  seek(ms: number): void;
  pause(): void;
};

type Props = {
  youtubeId: string;
  title: string;
  /** Range queued when the player first loads. */
  startMs: number;
  endMs: number | null;
  onTime?: (ms: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  className?: string;
  /** Shown in the fallback, e.g. "Pilot replay". */
  caption?: string;
};

const ERRORS: Record<number, string> = {
  2: "YouTube rejected the video ID.",
  5: "This browser can't play the video.",
  100: "The video was removed or made private.",
  101: "The owner doesn't allow this video to be embedded.",
  150: "The owner doesn't allow this video to be embedded.",
};

export const YouTubePlayer = forwardRef<PlayerHandle, Props>(
  function YouTubePlayer(
    {
      youtubeId,
      title,
      startMs,
      endMs,
      onTime,
      onPlayingChange,
      className,
      caption,
    },
    ref,
  ) {
    const host = useRef<HTMLDivElement>(null);
    const player = useRef<YTPlayer | null>(null);
    const range = useRef<{ start: number; end: number | null }>({
      start: startMs,
      end: endMs,
    });
    const pending = useRef<null | (() => void)>(null);
    const [state, setState] = useState<"idle" | "loading" | "ready" | "error">(
      "idle",
    );
    const [error, setError] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const [, forceRender] = useState(0);
    const onTimeRef = useRef(onTime);
    const onPlayingRef = useRef(onPlayingChange);
    useEffect(() => {
      onTimeRef.current = onTime;
      onPlayingRef.current = onPlayingChange;
    });

    const apply = useCallback(
      (start: number, end: number | null, autoplay: boolean) => {
        range.current = { start, end };
        const p = player.current;
        if (!p) return;
        const o = {
          videoId: youtubeId,
          startSeconds: start / 1000,
          ...(end ? { endSeconds: end / 1000 } : {}),
        };
        if (autoplay) p.loadVideoById(o);
        else p.cueVideoById(o);
      },
      [youtubeId],
    );

    const boot = useCallback(
      (then?: () => void) => {
        if (state === "ready") {
          then?.();
          return;
        }
        pending.current = then ?? null;
        if (state === "loading") return;
        setState("loading");
        loadApi()
          .then((YT) => {
            if (!host.current) return;
            const mount = document.createElement("div");
            host.current.replaceChildren(mount);
            player.current = new YT.Player(mount, {
              host: "https://www.youtube-nocookie.com",
              videoId: youtubeId,
              playerVars: {
                start: Math.floor(range.current.start / 1000),
                ...(range.current.end
                  ? { end: Math.ceil(range.current.end / 1000) }
                  : {}),
                rel: 0,
                playsinline: 1,
                modestbranding: 1,
                cc_load_policy: 1,
                origin: window.location.origin,
              },
              events: {
                onReady: () => {
                  setState("ready");
                  const next = pending.current;
                  pending.current = null;
                  if (next) next();
                  else apply(range.current.start, range.current.end, true);
                },
                onStateChange: (e) => {
                  const isPlaying = e.data === 1;
                  setPlaying(isPlaying);
                  onPlayingRef.current?.(isPlaying);
                },
                onError: (e) => {
                  setState("error");
                  setError(
                    ERRORS[e.data] ?? "The video couldn't be played here.",
                  );
                },
              },
            });
          })
          .catch(() => {
            setState("error");
            setError(
              "The YouTube player couldn't load on this network. The transcript and evidence below still work.",
            );
          });
      },
      [state, youtubeId, apply],
    );

    useImperativeHandle(
      ref,
      () => ({
        playRange(start, end) {
          range.current = { start, end };
          boot(() => apply(start, end, true));
        },
        cueRange(start, end) {
          range.current = { start, end };
          if (player.current && state === "ready") apply(start, end, false);
          else forceRender((n) => n + 1);
        },
        seek(ms) {
          if (player.current && state === "ready") {
            // seekTo cancels endSeconds; the poll below re-enforces the end.
            player.current.seekTo(ms / 1000, true);
          } else {
            range.current = { start: ms, end: range.current.end };
          }
        },
        pause() {
          player.current?.pauseVideo();
        },
      }),
      [boot, apply, state],
    );

    // Time polling while playing: report time and enforce the end bound.
    useEffect(() => {
      if (!playing) return;
      const t = window.setInterval(() => {
        const p = player.current;
        if (!p) return;
        const ms = Math.round(p.getCurrentTime() * 1000);
        onTimeRef.current?.(ms);
        const end = range.current.end;
        if (end && ms >= end + 250) p.pauseVideo();
      }, 250);
      return () => window.clearInterval(t);
    }, [playing]);

    // A different video: tear down so the next play loads it cleanly.
    useEffect(() => {
      range.current = { start: startMs, end: endMs };
      return () => {
        player.current?.destroy();
        player.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- only on video change
    }, [youtubeId]);
    const [prevId, setPrevId] = useState(youtubeId);
    if (prevId !== youtubeId) {
      setPrevId(youtubeId);
      setState("idle");
      setError(null);
      setPlaying(false);
    }

    const watch = youtubeWatchUrl(youtubeId, range.current.start);

    return (
      <div
        className={cn(
          "relative aspect-video w-full overflow-hidden rounded-[var(--radius)] border border-border bg-neutral-950",
          className,
        )}
      >
        <div
          ref={host}
          className="absolute inset-0 [&>iframe]:size-full [&>div]:size-full"
        />
        {state !== "ready" && state !== "error" && (
          <button
            type="button"
            onClick={() => boot()}
            className="group absolute inset-0 flex flex-col items-center justify-center gap-3 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-label={`Play ${title} from ${formatTimestamp(range.current.start)}`}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- remote thumbnail, no optimizer needed */}
            <img
              src={`https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`}
              alt=""
              className="absolute inset-0 size-full object-cover opacity-55 transition-opacity duration-[var(--motion-slow)] group-hover:opacity-40"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
            <span className="relative flex size-14 items-center justify-center rounded-full bg-white/95 text-neutral-950 transition-transform duration-[var(--motion-slow)] group-hover:scale-105">
              {state === "loading" ? (
                <span className="size-5 animate-spin rounded-full border-2 border-neutral-400 border-t-neutral-950" />
              ) : (
                <Play className="ml-0.5 size-6 fill-current" />
              )}
            </span>
            <span className="relative rounded-sm bg-black/60 px-2 py-0.5 text-xs font-medium tabular-nums">
              {formatTimestamp(range.current.start)}
              {range.current.end
                ? ` – ${formatTimestamp(range.current.end)}`
                : ""}
            </span>
            <span className="relative text-[11px] text-white/70">
              Loads YouTube when you press play
            </span>
          </button>
        )}
        {state === "error" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-neutral-900 p-6 text-center text-white">
            <VideoOff className="size-7 text-white/70" aria-hidden />
            <p className="max-w-sm text-sm">{error}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <a
                href={watch}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius)] bg-white px-3 py-1.5 text-xs font-medium text-neutral-950 hover:bg-white/90"
              >
                Open on YouTube at {formatTimestamp(range.current.start)}
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
              <button
                type="button"
                onClick={() => {
                  setState("idle");
                  setError(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius)] border border-white/30 px-3 py-1.5 text-xs hover:bg-white/10"
              >
                <RotateCcw className="size-3.5" aria-hidden /> Try again
              </button>
            </div>
            {caption && <p className="text-[11px] text-white/50">{caption}</p>}
          </div>
        )}
      </div>
    );
  },
);
