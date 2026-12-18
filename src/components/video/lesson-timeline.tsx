"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { Flag, Pin, Type } from "lucide-react";
import { formatTimestamp } from "@/lib/video/core";
import { cn } from "@/lib/utils";
import { conceptColor } from "./concept-color";

/**
 * The lesson timeline: one horizontal clock with an evidence lane per kind of
 * thing the system knows about the lesson, plus overlays for search matches,
 * the teacher's selection and the playhead.
 *
 *   Said        speech density per ten-second moment (transcript)
 *   On screen   visual notes density, frame samples, literal on-screen text
 *   Concepts    AI concept tags, shown where the topic changes
 *   Teacher     clips, notes/corrections, exclusions, pins
 *
 * Interactions: click a moment to inspect it; drag across any lane to select
 * a range; drag or arrow-key the selection handles to trim (←/→ 1 s,
 * Shift 5 s); click the ruler to seek. Everything is keyboard reachable.
 */

export type TimelineCue = {
  id: string;
  startMs: number;
  endMs: number;
  transcript: string;
  visualNotes: string;
  onScreenText: string[];
  frameSeconds: number[];
  concepts: string[];
};
export type TimelineAnnotation = {
  id: string;
  kind: string;
  startMs: number;
  endMs: number;
  body: string;
};
export type TimelineClip = {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  status: string;
};
export type TimelineHit = {
  key: string;
  rank: number;
  startMs: number;
  endMs: number;
  pinned: boolean;
};
export type Range = { startMs: number; endMs: number };

type Props = {
  durationMs: number;
  cues: TimelineCue[];
  annotations: TimelineAnnotation[];
  clips: TimelineClip[];
  hits: TimelineHit[];
  pins: Range[];
  selection: Range | null;
  selectedCueId: string | null;
  activeHitKey: string | null;
  playheadMs: number | null;
  onSelectCue: (cueId: string) => void;
  onSelectionChange: (range: Range | null) => void;
  onSeek: (ms: number) => void;
  onSelectHit: (key: string) => void;
};

const SNAP = 1000;
const snap = (ms: number) => Math.round(ms / SNAP) * SNAP;

export function LessonTimeline(props: Props) {
  const {
    durationMs,
    cues,
    annotations,
    clips,
    hits,
    pins,
    selection,
    selectedCueId,
    activeHitKey,
    playheadMs,
  } = props;
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<null | {
    mode: "new" | "start" | "end";
    anchor: number;
    moved: boolean;
  }>(null);
  const [hover, setHover] = useState<{ ms: number; x: number } | null>(null);

  const pct = useCallback(
    (ms: number) =>
      `${(Math.max(0, Math.min(durationMs, ms)) / durationMs) * 100}%`,
    [durationMs],
  );
  const msAt = useCallback(
    (clientX: number) => {
      const r = track.current?.getBoundingClientRect();
      if (!r) return 0;
      return Math.max(
        0,
        Math.min(durationMs, ((clientX - r.left) / r.width) * durationMs),
      );
    },
    [durationMs],
  );

  const ticks = useMemo(() => {
    const step =
      durationMs > 240_000 ? 30_000 : durationMs > 90_000 ? 20_000 : 10_000;
    const out: number[] = [];
    for (let t = 0; t <= durationMs; t += step) out.push(t);
    return out;
  }, [durationMs]);

  const maxWords = useMemo(
    () =>
      Math.max(
        1,
        ...cues.map((c) => c.transcript.split(/\s+/).filter(Boolean).length),
      ),
    [cues],
  );
  const maxVisual = useMemo(
    () => Math.max(1, ...cues.map((c) => c.visualNotes.length)),
    [cues],
  );

  // Concept markers only where a concept first appears in a run, packed
  // greedily into two rows with a minimum gap so labels never collide. The
  // full list for any moment is always in the inspector.
  const conceptMarks = useMemo(() => {
    const marks: {
      cueId: string;
      startMs: number;
      concept: string;
      row: number;
    }[] = [];
    const minGap = durationMs * 0.11;
    const lastInRow = [-Infinity, -Infinity];
    let prev = new Set<string>();
    for (const c of cues) {
      for (const concept of c.concepts) {
        if (prev.has(concept)) continue;
        const row = lastInRow.findIndex((last) => c.startMs - last >= minGap);
        if (row === -1) continue;
        lastInRow[row] = c.startMs;
        marks.push({ cueId: c.id, startMs: c.startMs, concept, row });
      }
      if (c.concepts.length) prev = new Set(c.concepts);
    }
    return marks;
  }, [cues, durationMs]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const ms = snap(msAt(e.clientX));
    drag.current = { mode: "new", anchor: ms, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const ms = msAt(e.clientX);
    const r = track.current?.getBoundingClientRect();
    if (r) setHover({ ms, x: e.clientX - r.left });
    const d = drag.current;
    if (!d) return;
    const at = snap(ms);
    if (d.mode === "new") {
      if (!d.moved && Math.abs(at - d.anchor) < SNAP) return;
      d.moved = true;
      props.onSelectionChange({
        startMs: Math.min(d.anchor, at),
        endMs: Math.max(d.anchor, at),
      });
    } else if (selection) {
      if (d.mode === "start")
        props.onSelectionChange({
          startMs: Math.min(at, selection.endMs - SNAP),
          endMs: selection.endMs,
        });
      else
        props.onSelectionChange({
          startMs: selection.startMs,
          endMs: Math.max(at, selection.startMs + SNAP),
        });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.mode !== "new" || d.moved) return;
    // A click, not a drag: select the moment under the pointer.
    const ms = msAt(e.clientX);
    const cue =
      cues.find((c) => ms >= c.startMs && ms < c.endMs) ??
      cues[cues.length - 1];
    if (cue) props.onSelectCue(cue.id);
  };

  const handleKey = (which: "start" | "end") => (e: React.KeyboardEvent) => {
    if (!selection) return;
    const step = e.shiftKey ? 5000 : 1000;
    const { startMs, endMs } = selection;
    const current = which === "start" ? startMs : endMs;
    let target: number;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") target = current - step;
    else if (e.key === "ArrowRight" || e.key === "ArrowUp")
      target = current + step;
    else if (e.key === "Home") target = which === "start" ? 0 : startMs + SNAP;
    else if (e.key === "End")
      target = which === "end" ? durationMs : endMs - SNAP;
    else return;
    e.preventDefault();
    if (which === "start")
      props.onSelectionChange({
        startMs: Math.max(0, Math.min(target, endMs - SNAP)),
        endMs,
      });
    else
      props.onSelectionChange({
        startMs,
        endMs: Math.min(durationMs, Math.max(target, startMs + SNAP)),
      });
  };

  const hoverCue = hover
    ? cues.find((c) => hover.ms >= c.startMs && hover.ms < c.endMs)
    : null;

  const lane = "relative h-9 border-b border-border/70";
  const label =
    "flex h-9 items-center gap-1.5 border-b border-border/70 pr-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground";

  return (
    <div
      className="viz-root select-none"
      role="group"
      aria-label="Lesson timeline"
    >
      <div className="grid grid-cols-[4.5rem_1fr] sm:grid-cols-[6.5rem_1fr]">
        {/* Ruler */}
        <div className="h-7" />
        <button
          type="button"
          className="relative h-7 cursor-pointer border-b border-border text-left"
          aria-label="Seek: click a time on the ruler"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            props.onSeek(((e.clientX - r.left) / r.width) * durationMs);
          }}
        >
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute bottom-0 h-2 border-l border-border"
              style={{ left: pct(t) }}
            >
              <span className="absolute -top-4 -translate-x-1/2 text-[10px] tabular-nums text-muted-foreground">
                {formatTimestamp(t)}
              </span>
            </span>
          ))}
        </button>

        {/* Lane labels */}
        <div className="col-start-1">
          <div className={label}>
            <span
              className="size-2 rounded-full"
              style={{ background: "var(--viz-series-1)" }}
            />
            Said
          </div>
          <div className={label}>
            <span
              className="size-2 rounded-full"
              style={{ background: "var(--viz-series-3)" }}
            />
            On screen
          </div>
          <div className={cn(label, "h-12")}>
            <span
              className="size-2 rounded-full"
              style={{ background: "var(--viz-series-4)" }}
            />
            Concepts
          </div>
          <div className={cn(label, "border-b-0")}>
            <span
              className="size-2 rounded-full"
              style={{ background: "var(--viz-series-2)" }}
            />
            Teacher
          </div>
        </div>

        {/* Tracks */}
        <div
          ref={track}
          className="relative col-start-2 cursor-crosshair touch-none"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            drag.current = null;
            setHover(null);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onPointerLeave={() => setHover(null)}
        >
          {/* Said */}
          <div className={lane}>
            {cues.map((c) => {
              const words = c.transcript.split(/\s+/).filter(Boolean).length;
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-label={`${formatTimestamp(c.startMs)} said: ${c.transcript.slice(0, 80) || "no speech"}`}
                  aria-pressed={selectedCueId === c.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => props.onSelectCue(c.id)}
                  className={cn(
                    "absolute inset-y-1.5 rounded-[2px] border-r border-background transition-[outline] focus-visible:outline-2 focus-visible:outline-ring",
                    selectedCueId === c.id && "outline-2 outline-foreground",
                  )}
                  style={{
                    left: pct(c.startMs),
                    width: `calc(${pct(c.endMs - c.startMs)} - 1px)`,
                    background: "var(--viz-series-1)",
                    opacity:
                      words === 0 ? 0.08 : 0.2 + 0.75 * (words / maxWords),
                  }}
                />
              );
            })}
          </div>
          {/* On screen */}
          <div className={lane}>
            {cues.map((c) => (
              <div
                key={c.id}
                className="absolute inset-y-1.5 rounded-[2px] border-r border-background"
                style={{
                  left: pct(c.startMs),
                  width: `calc(${pct(c.endMs - c.startMs)} - 1px)`,
                  background: "var(--viz-series-3)",
                  opacity: 0.15 + 0.6 * (c.visualNotes.length / maxVisual),
                }}
              />
            ))}
            {cues.flatMap((c) =>
              c.frameSeconds.map((s) => (
                <span
                  key={`${c.id}-${s}`}
                  className="absolute bottom-1 h-1.5 w-px bg-foreground/40"
                  style={{ left: pct(s * 1000) }}
                />
              )),
            )}
            {cues
              .filter((c) => c.onScreenText.length > 0)
              .map((c) => (
                <Type
                  key={`t-${c.id}`}
                  className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 text-foreground/80"
                  style={{ left: pct((c.startMs + c.endMs) / 2) }}
                  aria-hidden
                />
              ))}
          </div>
          {/* Concepts */}
          <div className={cn(lane, "h-12 overflow-hidden")}>
            {conceptMarks.map((m) => (
              <button
                key={`${m.cueId}-${m.concept}`}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => props.onSelectCue(m.cueId)}
                title={`${m.concept} · ${formatTimestamp(m.startMs)}`}
                className="absolute flex max-w-[9rem] items-center gap-1 truncate rounded-sm border bg-card px-1 text-[10px] leading-4 text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                style={{
                  left: pct(m.startMs),
                  top: m.row === 0 ? 4 : 24,
                  borderColor: conceptColor(m.concept),
                }}
              >
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: conceptColor(m.concept) }}
                />
                <span className="truncate">{m.concept}</span>
              </button>
            ))}
          </div>
          {/* Teacher */}
          <div className="relative h-9">
            {annotations
              .filter((a) => a.kind === "EXCLUDE")
              .map((a) => (
                <div
                  key={a.id}
                  title="Excluded from suggestions"
                  className="absolute inset-y-1 rounded-[2px] border border-destructive/50 bg-[repeating-linear-gradient(135deg,transparent_0_4px,hsl(var(--destructive)/0.25)_4px_6px)]"
                  style={{
                    left: pct(a.startMs),
                    width: pct(a.endMs - a.startMs),
                  }}
                />
              ))}
            {clips.map((c) => (
              <div
                key={c.id}
                title={`${c.title} (${c.status === "APPROVED" ? "approved" : "draft"})`}
                className={cn(
                  "absolute top-1.5 h-2.5 rounded-full",
                  c.status === "APPROVED"
                    ? ""
                    : "border border-dashed bg-transparent",
                )}
                style={{
                  left: pct(c.startMs),
                  width: pct(c.endMs - c.startMs),
                  background:
                    c.status === "APPROVED" ? "var(--viz-series-2)" : undefined,
                  borderColor: "var(--viz-series-2)",
                }}
              />
            ))}
            {annotations
              .filter((a) => a.kind !== "EXCLUDE")
              .map((a) => (
                <Flag
                  key={a.id}
                  className="pointer-events-none absolute bottom-0.5 size-3.5"
                  style={{ left: pct(a.startMs), color: "var(--viz-series-2)" }}
                  aria-label={`${a.kind.toLowerCase()} at ${formatTimestamp(a.startMs)}`}
                />
              ))}
            {pins.map((p) => (
              <Pin
                key={`${p.startMs}-${p.endMs}`}
                className="pointer-events-none absolute bottom-0.5 size-3.5 -translate-x-1/2 fill-current text-primary"
                style={{ left: pct(p.startMs) }}
                aria-label={`Pinned moment at ${formatTimestamp(p.startMs)}`}
              />
            ))}
          </div>

          {/* Search matches */}
          {hits.map((h) => (
            <button
              key={h.key}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => props.onSelectHit(h.key)}
              aria-label={`Match ${h.rank}: ${formatTimestamp(h.startMs)} to ${formatTimestamp(h.endMs)}`}
              className={cn(
                "group absolute inset-y-0 z-10 border-x transition-colors duration-[var(--motion-slow)] focus-visible:outline-2 focus-visible:outline-ring",
                activeHitKey === h.key
                  ? "border-primary bg-primary/15"
                  : "border-primary/40 bg-primary/[0.06] hover:bg-primary/10",
              )}
              style={{ left: pct(h.startMs), width: pct(h.endMs - h.startMs) }}
            >
              <span
                className={cn(
                  "absolute -top-2.5 left-1/2 flex size-5 -translate-x-1/2 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums",
                  activeHitKey === h.key
                    ? "bg-primary text-primary-foreground"
                    : "border border-primary bg-card text-primary",
                )}
              >
                {h.pinned ? <Pin className="size-2.5 fill-current" /> : h.rank}
              </span>
            </button>
          ))}

          {/* Selection */}
          {selection && (
            <div
              className="pointer-events-none absolute inset-y-0 z-20 border-x-2 border-foreground bg-foreground/[0.07]"
              style={{
                left: pct(selection.startMs),
                width: pct(selection.endMs - selection.startMs),
              }}
            >
              {(["start", "end"] as const).map((which) => (
                <span
                  key={which}
                  role="slider"
                  tabIndex={0}
                  aria-label={which === "start" ? "Clip start" : "Clip end"}
                  aria-valuemin={0}
                  aria-valuemax={Math.round(durationMs / 1000)}
                  aria-valuenow={Math.round(
                    (which === "start" ? selection.startMs : selection.endMs) /
                      1000,
                  )}
                  aria-valuetext={formatTimestamp(
                    which === "start" ? selection.startMs : selection.endMs,
                  )}
                  onKeyDown={handleKey(which)}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    drag.current = { mode: which, anchor: 0, moved: true };
                    track.current?.setPointerCapture(e.pointerId);
                  }}
                  className={cn(
                    "pointer-events-auto absolute top-1/2 h-10 w-3 -translate-y-1/2 cursor-ew-resize rounded-[2px] border border-background bg-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    which === "start" ? "-left-[7px]" : "-right-[7px]",
                  )}
                />
              ))}
              <span className="absolute -bottom-5 left-0 whitespace-nowrap text-[10px] font-medium tabular-nums text-foreground">
                {formatTimestamp(selection.startMs)}–
                {formatTimestamp(selection.endMs)} ·{" "}
                {Math.round((selection.endMs - selection.startMs) / 1000)} s
              </span>
            </div>
          )}

          {/* Playhead */}
          {playheadMs !== null && (
            <div
              className="pointer-events-none absolute inset-y-0 z-30 w-px bg-destructive transition-[left] duration-200 ease-linear"
              style={{ left: pct(playheadMs) }}
              aria-hidden
            >
              <span className="absolute -top-1 -left-1 size-2 rotate-45 bg-destructive" />
            </div>
          )}

          {/* Hover readout */}
          {hover && !drag.current && (
            <div
              className="pointer-events-none absolute -top-9 z-40 max-w-64 -translate-x-1/2 truncate rounded-[var(--radius)] border bg-popover px-2 py-1 text-[11px] text-popover-foreground shadow-[var(--shadow-overlay)]"
              style={{ left: hover.x }}
            >
              <span className="font-semibold tabular-nums">
                {formatTimestamp(hover.ms)}
              </span>
              {hoverCue?.transcript
                ? ` · “${hoverCue.transcript.slice(0, 60)}…”`
                : ""}
            </div>
          )}
        </div>
      </div>
      <p className="mt-6 text-[11px] text-muted-foreground">
        Click a moment to inspect it · drag across the lanes to select a clip ·
        drag the handles or use arrow keys (Shift = 5 s) to trim · click the
        ruler to seek
      </p>
    </div>
  );
}
