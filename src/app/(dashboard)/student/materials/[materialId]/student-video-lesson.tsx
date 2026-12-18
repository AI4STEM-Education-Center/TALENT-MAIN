"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, Search, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatTimestamp } from "@/lib/video/core";
import type { StudentLesson } from "@/lib/video/student-lesson";
import {
  StudentLessonView,
  type StudentClip,
} from "@/components/video/student-lesson-view";

type Card = {
  materialId: string;
  title: string;
  startMs: number;
  endMs: number;
  clipTitle: string | null;
  reason: string;
};

/**
 * A published YouTube lesson for a student, with a "find the moment" box that
 * searches only this student's class videos and offers at most one card.
 */
export function StudentVideoLesson({
  lesson,
  initialClipId,
}: {
  lesson: StudentLesson;
  initialClipId: string | null;
}) {
  const [classId, setClassId] = useState(lesson.classes[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [extraClips, setExtraClips] = useState<StudentClip[]>([]);
  const [focusId, setFocusId] = useState<string | null>(initialClipId);

  const ask = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setCard(null);
    setMessage(null);
    try {
      const res = await fetch("/api/student/videos/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ classId, query }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.error ?? "Search is unavailable right now.");
      if (data.card) setCard(data.card);
      else setMessage(data.reason);
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "Search is unavailable right now.",
      );
    } finally {
      setBusy(false);
    }
  };

  const clips = [...lesson.clips, ...extraClips];

  return (
    <div className="space-y-5 p-4 md:p-6">
      <Button variant="ghost" size="sm" asChild>
        <Link href="/student/materials">
          <ArrowLeft className="size-4" /> Course Materials
        </Link>
      </Button>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-3xl font-bold">{lesson.title}</h1>
          {lesson.topic && <Badge variant="secondary">{lesson.topic}</Badge>}
        </div>
        <p className="text-sm text-muted-foreground">
          {lesson.classes.map((c) => c.name).join(", ")} · Video ·{" "}
          {formatTimestamp(lesson.durationMs)}
        </p>
      </div>
      <StudentLessonView
        key={focusId ?? "none"}
        title={lesson.title}
        youtubeId={lesson.youtubeId}
        attribution={lesson.attribution}
        clips={clips}
        moments={lesson.moments}
        notes={lesson.notes}
        initialClipId={focusId}
        slot={
          <section
            aria-label="Find a moment"
            className="rounded-[var(--radius)] border p-3"
          >
            <h3 className="mb-2 flex items-center gap-1.5 text-sm">
              <Sparkles className="size-4" aria-hidden /> Find the moment
            </h3>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                ask();
              }}
            >
              {lesson.classes.length > 1 && (
                <select
                  value={classId}
                  onChange={(e) => setClassId(e.target.value)}
                  aria-label="Class"
                  className="h-9 rounded-[var(--radius)] border bg-background px-2 text-sm"
                >
                  {lesson.classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. why does he stop spinning on the floor?"
                aria-label="What do you want to see again?"
                className="h-9 min-w-0 flex-1 rounded-[var(--radius)] border border-input bg-background px-3 text-sm"
                maxLength={300}
              />
              <Button
                type="submit"
                size="sm"
                className="h-9"
                disabled={busy || !query.trim()}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Search />}
                <span className="sr-only sm:not-sr-only">Find</span>
              </Button>
            </form>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Searches your class&apos;s videos only. Don&apos;t include
              personal details.
            </p>
            {card && (
              <div className="mt-3 rounded-[var(--radius)] border border-primary/50 bg-accent/50 p-3 text-sm">
                <p className="font-medium">
                  Watch{" "}
                  <span className="tabular-nums">
                    {formatTimestamp(card.startMs)}–
                    {formatTimestamp(card.endMs)}
                  </span>{" "}
                  · {card.clipTitle ?? card.title}
                </p>
                {card.reason && (
                  <p className="mt-1 text-foreground/80">{card.reason}</p>
                )}
                {card.materialId === lesson.materialId ? (
                  <Button
                    size="sm"
                    className="mt-2"
                    onClick={() => {
                      const id = `found-${card.startMs}`;
                      setExtraClips((x) =>
                        x.some((c) => c.id === id)
                          ? x
                          : [
                              ...x,
                              {
                                id,
                                title: card.clipTitle ?? "Found moment",
                                explanation: card.reason,
                                startMs: card.startMs,
                                endMs: card.endMs,
                              },
                            ],
                      );
                      setFocusId(id);
                    }}
                  >
                    Play this moment
                  </Button>
                ) : (
                  <Button size="sm" className="mt-2" asChild>
                    <Link href={`/student/materials/${card.materialId}`}>
                      Open that lesson
                    </Link>
                  </Button>
                )}
              </div>
            )}
            {message && (
              <p className="mt-3 text-sm text-muted-foreground">{message}</p>
            )}
          </section>
        }
      />
    </div>
  );
}
