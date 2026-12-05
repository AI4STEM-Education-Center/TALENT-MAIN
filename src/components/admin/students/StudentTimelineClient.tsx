"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Layers,
  Loader2,
  Play,
  Search,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useIsClient } from "@/components/ui/local-time";
import { cn } from "@/lib/utils";
import { formatDurationMs } from "@/lib/simulation-stats";
import { RECORDING_RETENTION_DAYS } from "@/lib/session-recording";
import {
  buildDayRenderNodes,
  CATEGORY_DOT_CLASSES,
  groupTimelineByDay,
  TIMELINE_CATEGORIES,
  TIMELINE_CATEGORY_LABELS,
  type StudentTimelineEvent,
  type StudentTimelinePageResponse,
  type TimelineCategory,
  type TimelineOrder,
  type TimelineRenderNode,
} from "@/lib/student-timeline";
import {
  TimelineEventCard,
  type TimelineInspectorTarget,
} from "@/components/admin/students/TimelineEventCard";
import { ReplayModal } from "@/components/admin/students/ReplayModal";
import { CoachReviewDetailDrawer } from "@/components/teacher/CoachReviewDetailDrawer";
import { TranscriptDialog } from "@/components/admin/transcript/transcript-dialog";

/** Converts YYYY-MM-DD local date inputs into half-open [fromIso, toIso) UTC instants. */
function localDateToRangeBounds(
  fromDate: string,
  toDate: string,
): { fromIso: string | null; toIso: string | null } {
  let fromIso: string | null = null;
  let toIso: string | null = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
    const [y, m, d] = fromDate.split("-").map(Number);
    fromIso = new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
    const [y, m, d] = toDate.split("-").map(Number);
    // Half-open upper bound: midnight at the start of the NEXT local day.
    toIso = new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString();
  }
  return { fromIso, toIso };
}

function RepeatRunBlock({
  studentId,
  node,
  nested,
  onOpenInspector,
}: {
  studentId: string;
  node: Extract<TimelineRenderNode, { kind: "repeat_run" }>;
  nested?: boolean;
  onOpenInspector: (target: TimelineInspectorTarget) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={cn(
        "rounded-lg border border-dashed bg-muted/20 p-3",
        nested && "bg-background/60",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 text-left text-xs font-medium text-foreground"
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            CATEGORY_DOT_CLASSES[node.category],
          )}
        />
        <span>
          {node.events.length} consecutive{" "}
          {TIMELINE_CATEGORY_LABELS[node.category].toLowerCase()}
        </span>
        {node.totalDurationMs > 0 && (
          <span className="text-muted-foreground">
            · {formatDurationMs(node.totalDurationMs)} total
          </span>
        )}
        <span className="ml-auto text-primary">
          {open ? "Collapse" : "Expand"}
        </span>
      </button>
      {open && (
        <div className="mt-3 space-y-2 border-l-2 border-border pl-3">
          {node.events.map((ev) => (
            <TimelineEventCard
              key={ev.eventKey}
              studentId={studentId}
              event={ev}
              nested
              onOpenInspector={onOpenInspector}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RecordingGroupBlock({
  studentId,
  node,
  onOpenInspector,
}: {
  studentId: string;
  node: Extract<TimelineRenderNode, { kind: "recording_group" }>;
  onOpenInspector: (target: TimelineInspectorTarget) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const rec = node.recording;

  return (
    <div className="rounded-lg border border-amber-500/35 bg-amber-500/[0.04] p-3.5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Video className="size-3.5 text-amber-600 dark:text-amber-400" />
            <span className="font-semibold text-foreground">{rec.title}</span>
            <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
              {node.childCount} recorded{" "}
              {node.childCount === 1 ? "activity" : "activities"}
            </span>
          </div>
          {rec.subtitle && (
            <p className="text-xs text-muted-foreground">{rec.subtitle}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={() =>
              onOpenInspector({ kind: "replay", recordingId: rec.id })
            }
          >
            <Play className="size-3" /> Play here
          </Button>
          <Button size="sm" variant="default" className="h-7 text-xs" asChild>
            <Link href={`/admin/session-replays/${rec.id}`}>
              Full replay <ExternalLink className="size-3" />
            </Link>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Hide events" : "Show events"}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="space-y-2 border-l-2 border-amber-500/40 pl-3">
          {node.children.map((child) =>
            child.kind === "event" ? (
              <TimelineEventCard
                key={child.event.eventKey}
                studentId={studentId}
                event={child.event}
                nested
                onOpenInspector={onOpenInspector}
              />
            ) : child.kind === "repeat_run" ? (
              <RepeatRunBlock
                key={child.key}
                studentId={studentId}
                node={child}
                nested
                onOpenInspector={onOpenInspector}
              />
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}

function TimelineFilterBar({
  categoryCounts,
  selectedCategories,
  totalAcrossAllCategories,
  quizzes,
  quizId,
  fromDate,
  toDate,
  dateRangeInvalid,
  searchInput,
  appliedSearch,
  order,
  groupByRecording,
  hasFilters,
  shownCount,
  totalMatching,
  onClearCategories,
  onToggleCategory,
  onQuizChange,
  onFromDateChange,
  onToDateChange,
  onSearchInputChange,
  onApplySearch,
  onToggleOrder,
  onGroupByRecordingChange,
  onClearFilters,
}: {
  categoryCounts: Record<TimelineCategory, number>;
  selectedCategories: TimelineCategory[];
  totalAcrossAllCategories: number;
  quizzes: StudentTimelinePageResponse["quizzes"];
  quizId: string;
  fromDate: string;
  toDate: string;
  dateRangeInvalid: boolean;
  searchInput: string;
  appliedSearch: string;
  order: TimelineOrder;
  groupByRecording: boolean;
  hasFilters: boolean;
  shownCount: number;
  totalMatching: number;
  onClearCategories: () => void;
  onToggleCategory: (cat: TimelineCategory) => void;
  onQuizChange: (value: string) => void;
  onFromDateChange: (value: string) => void;
  onToDateChange: (value: string) => void;
  onSearchInputChange: (value: string) => void;
  onApplySearch: (value: string) => void;
  onToggleOrder: () => void;
  onGroupByRecordingChange: (checked: boolean) => void;
  onClearFilters: () => void;
}) {
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={selectedCategories.length === 0}
            onClick={onClearCategories}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
              selectedCategories.length === 0
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-background text-foreground/80 hover:bg-accent",
            )}
          >
            All
            <span className="tabular-nums opacity-75">
              {totalAcrossAllCategories}
            </span>
          </button>
          {TIMELINE_CATEGORIES.map((cat) => {
            const count = categoryCounts[cat] ?? 0;
            const active = selectedCategories.includes(cat);
            if (count === 0 && !active) return null;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={active}
                onClick={() => onToggleCategory(cat)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground/80 hover:bg-accent",
                )}
              >
                <span
                  className={cn(
                    "size-2 rounded-full",
                    CATEGORY_DOT_CLASSES[cat],
                  )}
                />
                {TIMELINE_CATEGORY_LABELS[cat]}
                <span className="tabular-nums opacity-75">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="grid gap-2.5 border-t pt-3 sm:grid-cols-2 lg:grid-cols-5">
          {quizzes.length > 0 && (
            <div className="space-y-1">
              <label
                htmlFor="timeline-quiz"
                className="text-xs font-medium text-muted-foreground"
              >
                Quiz
              </label>
              <select
                id="timeline-quiz"
                value={quizId}
                onChange={(e) => onQuizChange(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-2.5 text-sm"
              >
                <option value="">All quizzes</option>
                {quizzes.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.name}
                    {q.deleted ? " (removed)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="timeline-from"
              className="text-xs font-medium text-muted-foreground"
            >
              From date
            </label>
            <Input
              id="timeline-from"
              type="date"
              max={toDate || undefined}
              value={fromDate}
              onChange={(e) => onFromDateChange(e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="timeline-to"
              className="text-xs font-medium text-muted-foreground"
            >
              To date
            </label>
            <Input
              id="timeline-to"
              type="date"
              min={fromDate || undefined}
              value={toDate}
              onChange={(e) => onToDateChange(e.target.value)}
            />
          </div>

          <form
            className="space-y-1 lg:col-span-2"
            onSubmit={(e) => {
              e.preventDefault();
              onApplySearch(searchInput.trim());
            }}
          >
            <label
              htmlFor="timeline-search"
              className="text-xs font-medium text-muted-foreground"
            >
              Filter timeline text
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="timeline-search"
                  value={searchInput}
                  onChange={(e) => {
                    const next = e.target.value;
                    onSearchInputChange(next);
                    if (!next.trim() && appliedSearch) onApplySearch("");
                  }}
                  placeholder="Quiz name, simulation, material, diagnosis…"
                  className={cn("pl-8", searchInput && "pr-8")}
                />
                {searchInput && (
                  <button
                    type="button"
                    aria-label="Clear timeline search"
                    onClick={() => {
                      onSearchInputChange("");
                      onApplySearch("");
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
              <Button type="submit" size="sm" variant="secondary">
                Filter
              </Button>
            </div>
          </form>
        </div>

        {dateRangeInvalid && (
          <p role="alert" className="text-xs text-destructive">
            From date must be on or before To date.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={onToggleOrder}
            >
              <ArrowDownUp className="size-3.5" />
              {order === "desc" ? "Newest first" : "Oldest first (journey)"}
            </Button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground">
              <input
                type="checkbox"
                checked={groupByRecording}
                onChange={(e) => onGroupByRecordingChange(e.target.checked)}
                className="size-3.5 rounded border"
              />
              <Layers className="size-3.5" />
              Group activities by recorded session
            </label>

            {hasFilters && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={onClearFilters}
              >
                Clear filters
              </Button>
            )}
          </div>

          <span className="text-muted-foreground tabular-nums">
            Showing {shownCount} of {totalMatching}{" "}
            {totalMatching === 1 ? "event" : "events"}
          </span>
        </div>

        {(selectedCategories.length === 0 ||
          selectedCategories.includes("replay")) && (
          <p className="text-[11px] text-muted-foreground">
            Session replays are automatically retained for{" "}
            {RECORDING_RETENTION_DAYS} days. Replay jump times (≈) are
            approximate due to browser/server clock differences.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function TimelineDaySection({
  studentId,
  group,
  groupByRecording,
  referencedRecordings,
  onOpenInspector,
}: {
  studentId: string;
  group: ReturnType<typeof groupTimelineByDay>[number];
  groupByRecording: boolean;
  referencedRecordings: Record<string, StudentTimelineEvent>;
  onOpenInspector: (target: TimelineInspectorTarget) => void;
}) {
  const renderNodes = buildDayRenderNodes(group.events, {
    groupByRecording,
    collapseThreshold: 4,
    referencedRecordings,
  });

  return (
    <section className="space-y-3">
      <div className="sticky top-[var(--dashboard-header-h,0px)] z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/95 px-3 py-2 backdrop-blur-xs">
        <h2
          className="text-sm font-semibold text-foreground"
          suppressHydrationWarning
        >
          {group.dayLabel}
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            {group.events.length}{" "}
            {group.events.length === 1 ? "activity" : "activities"}
          </span>
          {Object.entries(group.countsByCategory).map(([cat, count]) => (
            <span key={cat} className="inline-flex items-center gap-1">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  CATEGORY_DOT_CLASSES[cat as TimelineCategory],
                )}
              />
              {TIMELINE_CATEGORY_LABELS[cat as TimelineCategory]} {count}
            </span>
          ))}
        </div>
      </div>

      <div className="space-y-2.5 border-l-2 border-border pl-4 ml-2">
        {renderNodes.map((node) => {
          if (node.kind === "event") {
            return (
              <TimelineEventCard
                key={node.event.eventKey}
                studentId={studentId}
                event={node.event}
                onOpenInspector={onOpenInspector}
              />
            );
          }
          if (node.kind === "recording_group") {
            return (
              <RecordingGroupBlock
                key={`rec-group:${node.recording.id}`}
                studentId={studentId}
                node={node}
                onOpenInspector={onOpenInspector}
              />
            );
          }
          return (
            <RepeatRunBlock
              key={node.key}
              studentId={studentId}
              node={node}
              onOpenInspector={onOpenInspector}
            />
          );
        })}
      </div>
    </section>
  );
}

function buildTimelineQueryString(opts: {
  selectedCategories: TimelineCategory[];
  quizId: string;
  fromDate: string;
  toDate: string;
  appliedSearch: string;
  order: TimelineOrder;
  cursor?: string | null;
}): string {
  const sp = new URLSearchParams();
  if (opts.selectedCategories.length > 0) {
    sp.set("category", opts.selectedCategories.join(","));
  }
  if (opts.quizId) sp.set("quizId", opts.quizId);
  const { fromIso, toIso } = localDateToRangeBounds(opts.fromDate, opts.toDate);
  if (fromIso) sp.set("from", fromIso);
  if (toIso) sp.set("to", toIso);
  if (opts.appliedSearch) sp.set("q", opts.appliedSearch);
  if (opts.order !== "desc") sp.set("order", opts.order);
  if (opts.cursor) sp.set("cursor", opts.cursor);
  return sp.toString();
}

function TimelineFeedBody({
  studentId,
  loading,
  eventsCount,
  hasFilters,
  dayGroups,
  groupByRecording,
  referencedRecordings,
  loadMoreError,
  hasMore,
  nextCursor,
  loadingMore,
  remainingCount,
  onClearFilters,
  onLoadMore,
  onOpenInspector,
}: {
  studentId: string;
  loading: boolean;
  eventsCount: number;
  hasFilters: boolean;
  dayGroups: ReturnType<typeof groupTimelineByDay>;
  groupByRecording: boolean;
  referencedRecordings: Record<string, StudentTimelineEvent>;
  loadMoreError: string | null;
  hasMore: boolean;
  nextCursor: string | null;
  loadingMore: boolean;
  remainingCount: number;
  onClearFilters: () => void;
  onLoadMore: (cursor: string) => void;
  onOpenInspector: (target: TimelineInspectorTarget) => void;
}) {
  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true">
        {[1, 2, 3, 4].map((n) => (
          <div
            key={n}
            className="h-24 animate-pulse rounded-lg border bg-muted/40"
          />
        ))}
      </div>
    );
  }

  if (eventsCount === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-2">
          <p className="text-sm font-medium">
            {hasFilters
              ? "No timeline events match these filters."
              : "No recorded activity for this student yet."}
          </p>
          {hasFilters && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClearFilters}
            >
              Clear filters
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {dayGroups.map((group) => (
        <TimelineDaySection
          key={group.dayKey}
          studentId={studentId}
          group={group}
          groupByRecording={groupByRecording}
          referencedRecordings={referencedRecordings}
          onOpenInspector={onOpenInspector}
        />
      ))}

      {loadMoreError && nextCursor && (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 text-sm text-destructive"
        >
          <span>{loadMoreError}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onLoadMore(nextCursor)}
          >
            Retry
          </Button>
        </div>
      )}

      {hasMore && nextCursor && (
        <div className="flex justify-center pt-2">
          <Button
            type="button"
            variant="outline"
            disabled={loadingMore}
            onClick={() => onLoadMore(nextCursor)}
          >
            {loadingMore ? (
              <>
                <Loader2 className="size-4 animate-spin" /> Loading older
                events…
              </>
            ) : (
              `Load more (${remainingCount} remaining)`
            )}
          </Button>
        </div>
      )}
    </div>
  );
}

function TimelineInspectorOverlays({
  inspector,
  onClose,
}: {
  inspector: TimelineInspectorTarget | null;
  onClose: () => void;
}) {
  if (!inspector) return null;
  if (inspector.kind === "replay") {
    return (
      <ReplayModal
        recordingId={inspector.recordingId}
        targetTimestampMs={inspector.targetTimestampMs}
        onClose={onClose}
      />
    );
  }
  if (inspector.kind === "coach") {
    return (
      <CoachReviewDetailDrawer
        sessionId={inspector.sessionId}
        apiBasePath="/api/admin/coach-reviews"
        onClose={onClose}
      />
    );
  }
  return (
    <TranscriptDialog
      conversationId={inspector.conversationId}
      onClose={onClose}
    />
  );
}

export function StudentTimelineClient({
  studentId,
  initialPage,
}: {
  studentId: string;
  initialPage: StudentTimelinePageResponse;
}) {
  const isClient = useIsClient();

  const [events, setEvents] = useState<StudentTimelineEvent[]>(
    initialPage.events,
  );
  const [referencedRecordings, setReferencedRecordings] = useState<
    Record<string, StudentTimelineEvent>
  >(initialPage.referencedRecordings);
  const [categoryCounts, setCategoryCounts] = useState(
    initialPage.categoryCounts,
  );
  const [totalMatching, setTotalMatching] = useState(initialPage.totalMatching);
  const [hasMore, setHasMore] = useState(initialPage.hasMore);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialPage.nextCursor,
  );
  const [quizzes] = useState(initialPage.quizzes);

  const [selectedCategories, setSelectedCategories] = useState<
    TimelineCategory[]
  >([]);
  const [quizId, setQuizId] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [order, setOrder] = useState<TimelineOrder>("desc");
  const [groupByRecording, setGroupByRecording] = useState(true);

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  // Single overlay state so Dialog and Sheet (both z-50) never stack.
  const [inspector, setInspector] = useState<TimelineInspectorTarget | null>(
    null,
  );

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const lastFetchedQueryRef = useRef<string | null>(null);

  const dateRangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);

  const buildQuery = useCallback(
    (cursor?: string | null) =>
      buildTimelineQueryString({
        selectedCategories,
        quizId,
        fromDate,
        toDate,
        appliedSearch,
        order,
        cursor,
      }),
    [selectedCategories, quizId, fromDate, toDate, appliedSearch, order],
  );

  const fetchTimeline = useCallback(
    async (mode: "replace" | "append", cursor?: string | null) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++requestSeqRef.current;

      setLoadMoreError(null);
      if (mode === "replace") {
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }

      try {
        const qs = buildQuery(cursor);
        const url = `/api/admin/students/${encodeURIComponent(studentId)}/timeline${qs ? `?${qs}` : ""}`;
        const res = await fetch(url, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(err?.error ?? "Could not load timeline.");
        }
        const data = (await res.json()) as StudentTimelinePageResponse;
        if (controller.signal.aborted || reqId !== requestSeqRef.current)
          return;

        setCategoryCounts(data.categoryCounts);
        setTotalMatching(data.totalMatching);
        setHasMore(data.hasMore);
        setNextCursor(data.nextCursor);

        if (mode === "replace") {
          setEvents(data.events);
          setReferencedRecordings(data.referencedRecordings);
        } else {
          setEvents((prev) => {
            const seen = new Set(prev.map((e) => e.eventKey));
            return [
              ...prev,
              ...data.events.filter((e) => !seen.has(e.eventKey)),
            ];
          });
          setReferencedRecordings((prev) => ({
            ...prev,
            ...data.referencedRecordings,
          }));
        }
      } catch (err) {
        if (controller.signal.aborted || reqId !== requestSeqRef.current)
          return;
        const message =
          err instanceof Error ? err.message : "Could not load timeline.";
        if (mode === "replace") setError(message);
        else setLoadMoreError(message);
      } finally {
        if (!controller.signal.aborted && reqId === requestSeqRef.current) {
          // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- guarded by aborted + monotonic request id
          setLoading(false);
          // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- guarded by aborted + monotonic request id
          setLoadingMore(false);
        }
      }
    },
    [buildQuery, studentId],
  );

  const queryString = useMemo(() => buildQuery(null), [buildQuery]);

  // Skip initial fetch because SSR already provided initialPage; fetch only when
  // the query actually changes (StrictMode-safe) and dates are valid.
  useEffect(() => {
    if (dateRangeInvalid) return;
    if (lastFetchedQueryRef.current === null) {
      lastFetchedQueryRef.current = queryString;
      return;
    }
    if (lastFetchedQueryRef.current === queryString) return;
    lastFetchedQueryRef.current = queryString;
    void fetchTimeline("replace", null);
  }, [dateRangeInvalid, fetchTimeline, queryString]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const toggleCategory = (cat: TimelineCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const clearFilters = () => {
    setSelectedCategories([]);
    setQuizId("");
    setFromDate("");
    setToDate("");
    setSearchInput("");
    setAppliedSearch("");
    setOrder("desc");
  };

  const hasFilters = Boolean(
    selectedCategories.length > 0 ||
    quizId ||
    fromDate ||
    toDate ||
    appliedSearch ||
    order !== "desc",
  );

  // Hydration-safe day grouping: UTC before mount, browser local date after mount.
  const dayGroups = useMemo(() => {
    const timeZone = isClient ? undefined : "UTC";
    const keyFmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const labelFmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    return groupTimelineByDay(events, (ms) => {
      const date = new Date(ms);
      return { key: keyFmt.format(date), label: labelFmt.format(date) };
    });
  }, [events, isClient]);

  const totalAcrossAllCategories = useMemo(
    () => Object.values(categoryCounts).reduce((sum, count) => sum + count, 0),
    [categoryCounts],
  );

  return (
    <div className="space-y-4">
      <TimelineFilterBar
        categoryCounts={categoryCounts}
        selectedCategories={selectedCategories}
        totalAcrossAllCategories={totalAcrossAllCategories}
        quizzes={quizzes}
        quizId={quizId}
        fromDate={fromDate}
        toDate={toDate}
        dateRangeInvalid={dateRangeInvalid}
        searchInput={searchInput}
        appliedSearch={appliedSearch}
        order={order}
        groupByRecording={groupByRecording}
        hasFilters={hasFilters}
        shownCount={events.length}
        totalMatching={totalMatching}
        onClearCategories={() => setSelectedCategories([])}
        onToggleCategory={toggleCategory}
        onQuizChange={setQuizId}
        onFromDateChange={setFromDate}
        onToDateChange={setToDate}
        onSearchInputChange={setSearchInput}
        onApplySearch={setAppliedSearch}
        onToggleOrder={() =>
          setOrder((prev) => (prev === "desc" ? "asc" : "desc"))
        }
        onGroupByRecordingChange={setGroupByRecording}
        onClearFilters={clearFilters}
      />

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <span>{error}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void fetchTimeline("replace", null)}
          >
            Retry
          </Button>
        </div>
      )}

      <TimelineFeedBody
        studentId={studentId}
        loading={loading}
        eventsCount={events.length}
        hasFilters={hasFilters}
        dayGroups={dayGroups}
        groupByRecording={groupByRecording}
        referencedRecordings={referencedRecordings}
        loadMoreError={loadMoreError}
        hasMore={hasMore}
        nextCursor={nextCursor}
        loadingMore={loadingMore}
        remainingCount={totalMatching - events.length}
        onClearFilters={clearFilters}
        onLoadMore={(cursor) => void fetchTimeline("append", cursor)}
        onOpenInspector={setInspector}
      />

      <TimelineInspectorOverlays
        inspector={inspector}
        onClose={() => setInspector(null)}
      />
    </div>
  );
}
