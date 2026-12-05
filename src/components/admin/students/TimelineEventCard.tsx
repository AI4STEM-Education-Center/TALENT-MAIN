"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Play,
  Video,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LocalTime } from "@/components/ui/local-time";
import { cn } from "@/lib/utils";
import { formatDurationMs } from "@/lib/simulation-stats";
import { formatOffset } from "@/lib/session-recording";
import {
  CATEGORY_BADGE_CLASSES,
  CATEGORY_DOT_CLASSES,
  TIMELINE_CATEGORY_LABELS,
  type LazyEventDetailPayload,
  type StudentTimelineEvent,
  type TimelineEventTone,
} from "@/lib/student-timeline";

export type TimelineInspectorTarget =
  | { kind: "replay"; recordingId: string; targetTimestampMs?: number | null }
  | { kind: "coach"; sessionId: string }
  | { kind: "transcript"; conversationId: string };

function toneClass(tone: TimelineEventTone): string {
  switch (tone) {
    case "success":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    case "warning":
      return "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300";
    case "danger":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    case "info":
      return "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300";
    default:
      return "border-border bg-muted/50 text-muted-foreground";
  }
}

export function TimelineEventCard({
  studentId,
  event,
  nested = false,
  onOpenInspector,
}: {
  studentId: string;
  event: StudentTimelineEvent;
  nested?: boolean;
  onOpenInspector: (target: TimelineInspectorTarget) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [lazyData, setLazyData] = useState<LazyEventDetailPayload | null>(null);
  const [lazyLoading, setLazyLoading] = useState(false);
  const [lazyError, setLazyError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const hasInlineDetails = Boolean(
    event.inlineDetails?.controls?.length ||
    event.inlineDetails?.pagesViewed?.length ||
    event.inlineDetails?.guardrailReasons?.length,
  );
  const hasExpandable = hasInlineDetails || Boolean(event.expandableDetail);

  const toggleExpand = async () => {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (!event.expandableDetail || lazyData) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLazyLoading(true);
    setLazyError(null);
    try {
      const { source, eventId } = event.expandableDetail;
      const res = await fetch(
        `/api/admin/students/${encodeURIComponent(studentId)}/events/${encodeURIComponent(source)}/${encodeURIComponent(eventId)}`,
        { cache: "no-store", signal: controller.signal },
      );
      if (!res.ok) throw new Error("Could not load details.");
      const body = (await res.json()) as LazyEventDetailPayload;
      if (!controller.signal.aborted) setLazyData(body);
    } catch {
      if (!controller.signal.aborted) {
        setLazyError("Could not load details. Try again.");
      }
    } finally {
      // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- aborted request must not clear successor loading state
      if (!controller.signal.aborted) setLazyLoading(false);
    }
  };

  return (
    <div
      className={cn(
        "relative rounded-lg border bg-card p-3.5 transition-colors",
        nested && "bg-background/80",
      )}
    >
      {/* Top row: timestamp, category badge, title, actions */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span
              className={cn(
                "size-2 shrink-0 rounded-full",
                CATEGORY_DOT_CLASSES[event.category],
              )}
              aria-hidden
            />
            <LocalTime
              value={event.timestamp}
              format="time"
              className="font-mono text-muted-foreground"
            />
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                CATEGORY_BADGE_CLASSES[event.category],
              )}
            >
              {TIMELINE_CATEGORY_LABELS[event.category]}
            </span>
            {event.className && (
              <span className="rounded border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {event.className}
              </span>
            )}
            {event.quizName && event.source !== "quiz_run" && (
              <span className="rounded border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                Quiz: {event.quizName}
              </span>
            )}
          </div>

          <p className="text-sm font-semibold text-foreground break-words">
            {event.title}
          </p>

          {event.subtitle && (
            <p className="text-xs text-muted-foreground">{event.subtitle}</p>
          )}
        </div>

        {/* Deep inspection actions */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {event.replayMatch && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              title="Approximate jump inside the overlapping recorded session"
              onClick={() =>
                onOpenInspector({
                  kind: "replay",
                  recordingId: event.replayMatch!.recordingId,
                  targetTimestampMs: event.replayMatch!.targetTimestampMs,
                })
              }
            >
              <Video className="size-3 text-amber-600 dark:text-amber-400" />
              Replay ≈ {formatOffset(event.replayMatch.approxOffsetMs)}
            </Button>
          )}

          {event.action?.kind === "attempt_review" && (
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <Link href={event.action.href}>
                {event.action.label} <ExternalLink className="size-3" />
              </Link>
            </Button>
          )}

          {event.action?.kind === "replay" && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() =>
                  onOpenInspector({
                    kind: "replay",
                    recordingId:
                      event.action!.kind === "replay"
                        ? event.action!.recordingId
                        : event.id,
                  })
                }
              >
                <Play className="size-3" /> Play here
              </Button>
              <Button
                size="sm"
                variant="default"
                className="h-7 text-xs"
                asChild
              >
                <Link href={event.action.href}>
                  Full replay <ExternalLink className="size-3" />
                </Link>
              </Button>
            </>
          )}

          {event.action?.kind === "coach_drawer" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() =>
                onOpenInspector({
                  kind: "coach",
                  sessionId:
                    event.action!.kind === "coach_drawer"
                      ? event.action!.sessionId
                      : event.id,
                })
              }
            >
              {event.action.label}
            </Button>
          )}

          {event.action?.kind === "transcript_dialog" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() =>
                onOpenInspector({
                  kind: "transcript",
                  conversationId:
                    event.action!.kind === "transcript_dialog"
                      ? event.action!.conversationId
                      : event.id,
                })
              }
            >
              {event.action.label}
            </Button>
          )}

          {event.action?.kind === "material_link" && (
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <Link href={event.action.href}>
                {event.action.label} <ExternalLink className="size-3" />
              </Link>
            </Button>
          )}

          {event.action?.kind === "survey_link" && (
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <Link href={event.action.href}>
                {event.action.label} <ExternalLink className="size-3" />
              </Link>
            </Button>
          )}

          {event.action?.kind === "consent_pdf" && (
            <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
              <a href={event.action.href} target="_blank" rel="noreferrer">
                {event.action.label} <ExternalLink className="size-3" />
              </a>
            </Button>
          )}
        </div>
      </div>

      {/* Badges & metrics */}
      {(event.badges.length > 0 || event.metrics.length > 0) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {event.badges.map((badge, idx) => (
            <Badge
              key={`${badge.label}-${idx}`}
              variant="outline"
              className={cn("text-[11px] font-medium", toneClass(badge.tone))}
            >
              {badge.label}
            </Badge>
          ))}
          {event.metrics.map((metric) => (
            <span
              key={metric.label}
              className="text-xs text-muted-foreground tabular-nums"
            >
              <span className="font-medium text-foreground">
                {metric.value}
              </span>{" "}
              {metric.label}
            </span>
          ))}
        </div>
      )}

      {event.detailPreview && (
        <p className="mt-2 rounded bg-muted/40 px-2.5 py-1.5 text-xs text-foreground/90 whitespace-pre-wrap break-words">
          {event.detailPreview}
        </p>
      )}

      {/* Expandable details */}
      {hasExpandable && (
        <div className="mt-2">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => void toggleExpand()}
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {expanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            {event.expandableDetail?.label ??
              (event.inlineDetails?.controls
                ? `Control breakdown (${event.inlineDetails.controls.length})`
                : event.inlineDetails?.pagesViewed
                  ? `Page reading breakdown (${event.inlineDetails.pagesViewed.length})`
                  : "Details")}
          </button>

          {expanded && (
            <div className="mt-2 rounded-md border bg-muted/20 p-3 text-xs space-y-2">
              {event.inlineDetails?.controls && (
                <div>
                  <p className="font-medium text-muted-foreground mb-1">
                    Controls adjusted
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {event.inlineDetails.controls.map((c) => (
                      <span
                        key={c.label}
                        className="rounded border bg-background px-2 py-0.5 tabular-nums"
                      >
                        {c.label}: <strong>{c.count}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {event.inlineDetails?.pagesViewed && (
                <div>
                  <p className="font-medium text-muted-foreground mb-1">
                    Visible time per page
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {event.inlineDetails.pagesViewed.map((p) => (
                      <span
                        key={p.page}
                        className="rounded border bg-background px-2 py-0.5 tabular-nums"
                      >
                        p. {p.page}: <strong>{formatDurationMs(p.ms)}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {event.inlineDetails?.guardrailReasons &&
                event.inlineDetails.guardrailReasons.length > 0 && (
                  <div>
                    <p className="font-medium text-muted-foreground mb-1">
                      Guardrail triggers
                    </p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {event.inlineDetails.guardrailReasons.map((reason, i) => (
                        <li key={`${reason}-${i}`}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                )}

              {lazyLoading && (
                <div className="flex items-center gap-1.5 text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" /> Loading…
                </div>
              )}

              {lazyError && (
                <p role="alert" className="text-destructive">
                  {lazyError}
                </p>
              )}

              {lazyData?.source === "survey" && (
                <dl className="space-y-2">
                  {lazyData.items.length === 0 ? (
                    <p className="text-muted-foreground">
                      No recorded answers.
                    </p>
                  ) : (
                    lazyData.items.map((item, idx) => (
                      <div key={`${item.prompt}-${idx}`}>
                        <dt className="font-medium text-foreground">
                          {item.prompt}
                        </dt>
                        <dd className="text-muted-foreground whitespace-pre-wrap">
                          {item.answer || "—"}
                        </dd>
                      </div>
                    ))
                  )}
                </dl>
              )}

              {lazyData?.source === "message" && (
                <div className="space-y-1">
                  <p className="font-medium text-foreground">
                    {lazyData.subject}
                  </p>
                  <p className="whitespace-pre-wrap text-muted-foreground">
                    {lazyData.body}
                  </p>
                </div>
              )}

              {lazyData?.source === "quiz_summary" && (
                <div className="space-y-1">
                  <p className="font-medium text-muted-foreground">
                    AI Summary ({lazyData.recommendationsCount} recommended
                    material{lazyData.recommendationsCount === 1 ? "" : "s"})
                  </p>
                  <p className="whitespace-pre-wrap text-foreground">
                    {lazyData.summary || "No summary generated."}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
