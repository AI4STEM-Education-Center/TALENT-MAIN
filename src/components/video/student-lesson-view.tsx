"use client";

import { useRef, useState } from "react";
import {
  ExternalLink,
  Lightbulb,
  ListVideo,
  PlayCircle,
  RotateCcw,
  ScrollText,
} from "lucide-react";
import { formatTimestamp, youtubeWatchUrl } from "@/lib/video/core";
import { cn } from "@/lib/utils";
import { YouTubePlayer, type PlayerHandle } from "./youtube-player";

/**
 * What a student sees for one published lesson: the original YouTube embed,
 * the teacher's approved clips as "Watch 0:30–1:10" buttons, notes the teacher
 * marked for students, and a time-synced transcript. Used by the student
 * reader and, unchanged, by the teacher's "Student view" preview.
 */

export type StudentClip = {
  id: string;
  title: string;
  explanation: string;
  startMs: number;
  endMs: number;
};
export type StudentMoment = {
  startMs: number;
  endMs: number;
  transcript: string;
};
export type StudentNote = { body: string; startMs: number; endMs: number };

export function StudentLessonView({
  title,
  youtubeId,
  attribution,
  clips,
  moments,
  notes,
  initialClipId,
  slot,
}: {
  title: string;
  youtubeId: string;
  attribution: string | null;
  clips: StudentClip[];
  moments: StudentMoment[];
  notes: StudentNote[];
  initialClipId?: string | null;
  /** Extra content under the clips, e.g. the student's "find a moment" box. */
  slot?: React.ReactNode;
}) {
  const player = useRef<PlayerHandle>(null);
  const initial = clips.find((c) => c.id === initialClipId) ?? null;
  const [active, setActive] = useState<StudentClip | null>(initial);
  const [time, setTime] = useState<number | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

  const play = (c: StudentClip) => {
    setActive(c);
    player.current?.playRange(c.startMs, c.endMs);
  };
  const activeNotes = active
    ? notes.filter((n) => n.startMs < active.endMs && active.startMs < n.endMs)
    : [];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="space-y-3">
        <YouTubePlayer
          ref={player}
          youtubeId={youtubeId}
          title={title}
          startMs={active?.startMs ?? 0}
          endMs={active?.endMs ?? null}
          onTime={setTime}
        />
        {active ? (
          <div className="rounded-[var(--radius)] border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold">
                <span className="tabular-nums">
                  {formatTimestamp(active.startMs)}–
                  {formatTimestamp(active.endMs)}
                </span>{" "}
                · {active.title}
              </p>
              <button
                type="button"
                onClick={() => play(active)}
                className="ml-auto inline-flex items-center gap-1 rounded-[var(--radius)] border px-2 py-1 text-xs hover:bg-accent"
              >
                <RotateCcw className="size-3.5" /> Replay
              </button>
            </div>
            {active.explanation && (
              <p className="mt-1.5 text-sm text-foreground/85">
                {active.explanation}
              </p>
            )}
            {activeNotes.map((n) => (
              <p
                key={n.body}
                className="mt-2 flex gap-2 rounded-[var(--radius)] bg-yellow-50 p-2 text-sm text-yellow-950 dark:bg-yellow-500/10 dark:text-yellow-100"
              >
                <Lightbulb className="mt-0.5 size-4 shrink-0" aria-hidden />{" "}
                {n.body}
              </p>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {attribution && <span>{attribution}</span>}
          <a
            href={youtubeWatchUrl(youtubeId, active?.startMs ?? 0)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary hover:underline"
          >
            Open the full lesson on YouTube <ExternalLink className="size-3" />
          </a>
        </div>
      </div>

      <div className="space-y-5">
        <section aria-label="Clips from your teacher">
          <h3 className="mb-2 flex items-center gap-1.5 text-sm">
            <ListVideo className="size-4" aria-hidden /> Clips from your teacher
          </h3>
          {clips.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No clips yet. You can watch the whole lesson.
            </p>
          ) : (
            <ul className="space-y-1.5">
              {clips.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => play(c)}
                    aria-pressed={active?.id === c.id}
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-[var(--radius)] border p-2.5 text-left transition-colors duration-[var(--motion-fast)]",
                      active?.id === c.id
                        ? "border-primary bg-accent"
                        : "hover:bg-accent/60",
                    )}
                  >
                    <PlayCircle
                      className="mt-0.5 size-5 shrink-0 text-primary"
                      aria-hidden
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">
                        Watch{" "}
                        <span className="tabular-nums">
                          {formatTimestamp(c.startMs)}–
                          {formatTimestamp(c.endMs)}
                        </span>{" "}
                        · {c.title}
                      </span>
                      {c.explanation && (
                        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                          {c.explanation}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        {slot}
        <section aria-label="Transcript">
          <button
            type="button"
            onClick={() => setShowTranscript((v) => !v)}
            aria-expanded={showTranscript}
            className="flex items-center gap-1.5 text-sm font-semibold"
          >
            <ScrollText className="size-4" aria-hidden />{" "}
            {showTranscript ? "Hide" : "Read"} the transcript
          </button>
          {showTranscript && (
            <ol className="mt-2 max-h-80 space-y-1 overflow-y-auto rounded-[var(--radius)] border p-2 text-sm">
              {moments.map((m) => {
                const now =
                  time !== null && time >= m.startMs && time < m.endMs;
                return (
                  <li
                    key={m.startMs}
                    className={cn(
                      "flex gap-2 rounded-sm px-1 py-0.5",
                      now && "bg-accent",
                    )}
                  >
                    <button
                      type="button"
                      className="shrink-0 font-mono text-[11px] tabular-nums text-primary hover:underline"
                      onClick={() =>
                        player.current?.playRange(
                          m.startMs,
                          active?.endMs && m.startMs < active.endMs
                            ? active.endMs
                            : m.endMs + 20_000,
                        )
                      }
                    >
                      {formatTimestamp(m.startMs)}
                    </button>
                    <span>
                      {m.transcript || (
                        <span className="text-muted-foreground">
                          (no speech)
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          <p className="mt-1 text-[11px] text-muted-foreground">
            Machine transcript; it may contain errors.
          </p>
        </section>
      </div>
    </div>
  );
}
