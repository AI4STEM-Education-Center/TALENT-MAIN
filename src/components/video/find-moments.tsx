"use client";

import { useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CircleSlash,
  Loader2,
  Pin,
  PinOff,
  Play,
  Scissors,
  Search,
  X,
} from "lucide-react";
import { formatTimestamp } from "@/lib/video/core";
import type { SearchResult, VideoCandidate } from "@/lib/video/search";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BENCHMARK_PROMPTS } from "./benchmark-prompts";

export type { SearchResult, VideoCandidate };

const PATH_LABEL = {
  lexical: "Words",
  text: "Meaning",
  media: "Picture + sound",
} as const;

function PathChips({ c }: { c: VideoCandidate }) {
  return (
    <div className="flex flex-wrap gap-1">
      {(Object.keys(PATH_LABEL) as (keyof typeof PATH_LABEL)[]).map((k) => {
        const r = c.ranks[k];
        return (
          <span
            key={k}
            title={
              r
                ? `${PATH_LABEL[k]} search ranked this #${r}`
                : `${PATH_LABEL[k]} search did not rank this in its top ten`
            }
            className={cn(
              "rounded-sm border px-1.5 py-px text-[10.5px] tabular-nums",
              r
                ? "border-foreground/25 text-foreground"
                : "border-dashed text-muted-foreground/70",
            )}
          >
            {PATH_LABEL[k]} {r ? `#${r}` : "–"}
          </span>
        );
      })}
      {c.rerankPosition && (
        <span
          className="rounded-sm border border-primary/50 px-1.5 py-px text-[10.5px] text-primary"
          title="Local Qwen4 reading order"
        >
          Qwen4 #{c.rerankPosition}
        </span>
      )}
    </div>
  );
}

export function FindMoments({
  result,
  loading,
  error,
  activeKey,
  currentMaterialId,
  onSearch,
  onClear,
  onSelect,
  onPreview,
  onTrim,
  onDecide,
}: {
  result: SearchResult | null;
  loading: boolean;
  error: string | null;
  activeKey: string | null;
  currentMaterialId: string;
  onSearch: (context: string, query: string) => void;
  onClear: () => void;
  onSelect: (c: VideoCandidate) => void;
  onPreview: (c: VideoCandidate) => void;
  onTrim: (c: VideoCandidate) => void;
  onDecide: (
    c: VideoCandidate,
    decision: "PINNED" | "DISMISSED" | "CLEAR",
  ) => void;
}) {
  const [context, setContext] = useState("");
  const [query, setQuery] = useState("");
  const submit = (ctx = context, q = query) => {
    if (!ctx.trim() && !q.trim()) return;
    onSearch(ctx.trim(), q.trim());
  };
  const d = result?.diagnostics;
  const degraded =
    d &&
    (d.text.status !== "ok" ||
      d.media.status !== "ok" ||
      d.rerank.status !== "ok");

  return (
    <div className="space-y-3">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        role="search"
        aria-label="Find a moment in this class's videos"
      >
        <div className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]">
          <label className="sr-only" htmlFor="vm-context">
            Concept
          </label>
          <input
            id="vm-context"
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder="Concept, e.g. Friction"
            className="h-11 rounded-[var(--radius)] border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          />
          <label className="sr-only" htmlFor="vm-query">
            Teaching goal or question
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              id="vm-query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type a teaching goal or a student's question…"
              className="h-11 w-full rounded-[var(--radius)] border border-input bg-background pl-9 pr-3 text-[15px] focus-visible:outline-2 focus-visible:outline-ring"
            />
          </div>
          <Button type="submit" className="h-11" disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <Search />}
            Find moments
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground">
            Try a frozen benchmark request:
          </span>
          {BENCHMARK_PROMPTS.map((p) => (
            <button
              key={p.query}
              type="button"
              onClick={() => {
                setContext(p.context);
                setQuery(p.query);
                submit(p.context, p.query);
              }}
              className="max-w-[16rem] truncate rounded-full border px-2.5 py-1 hover:bg-accent"
              title={p.query}
            >
              <span className="font-medium">{p.context}</span> · {p.query}
            </button>
          ))}
        </div>
      </form>

      {error && (
        <p className="flex items-center gap-2 rounded-[var(--radius)] border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <AlertTriangle className="size-4" aria-hidden /> {error}
        </p>
      )}

      {loading && !result && (
        <ul className="space-y-2" aria-busy="true" aria-label="Searching">
          {[0, 1, 2].map((i) => (
            <li
              key={i}
              className="h-20 animate-pulse rounded-[var(--radius)] border bg-muted/50"
            />
          ))}
        </ul>
      )}

      {result && (
        <div
          className={cn(
            "space-y-2 transition-opacity",
            loading && "opacity-50",
          )}
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 className="text-sm">
              {result.candidates.length
                ? `${result.candidates.length} moment${result.candidates.length === 1 ? "" : "s"} for “${result.context ? `${result.context}: ` : ""}${result.query}”`
                : "No moments found"}
            </h3>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {d?.totalMs} ms · {d?.revisions} lesson
              {d?.revisions === 1 ? "" : "s"} searched
              {result.dismissedCount > 0 &&
                ` · ${result.dismissedCount} dismissed hidden`}
            </span>
            <button
              type="button"
              onClick={onClear}
              className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" /> Clear
            </button>
          </div>
          {result.noMatchReason && (
            <p className="text-sm text-muted-foreground">
              {result.noMatchReason}
            </p>
          )}
          {degraded && (
            <p className="flex items-start gap-2 rounded-[var(--radius)] border border-yellow-500/40 bg-yellow-50 p-2 text-xs text-yellow-900 dark:bg-yellow-500/10 dark:text-yellow-200">
              <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
              <span>
                Running in a reduced mode:
                {d!.text.status !== "ok" &&
                  ` meaning search ${d!.text.detail ?? "unavailable"};`}
                {d!.media.status !== "ok" &&
                  ` picture+sound ${d!.media.detail ?? "unavailable"};`}
                {d!.rerank.status !== "ok" &&
                  ` Qwen4 ranking ${d!.rerank.detail ?? "unavailable"}.`}{" "}
                Word search still works.
              </span>
            </p>
          )}
          <ol
            className="max-h-[26rem] space-y-2 overflow-y-auto overscroll-contain pr-1"
            aria-label="Matching moments"
          >
            {result.candidates.map((c, i) => {
              const key = `${c.revisionId}:${c.segmentId}`;
              const elsewhere = c.materialId !== currentMaterialId;
              return (
                <li key={key}>
                  <div
                    className={cn(
                      "group rounded-[var(--radius)] border bg-card p-3 transition-colors duration-[var(--motion-fast)]",
                      activeKey === key
                        ? "border-primary ring-1 ring-primary"
                        : "hover:border-foreground/30",
                    )}
                  >
                    <button
                      type="button"
                      className="block w-full text-left"
                      onClick={() => onSelect(c)}
                      aria-pressed={activeKey === key}
                    >
                      <div className="flex items-start gap-2.5">
                        <span
                          className={cn(
                            "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                            i === 0
                              ? "bg-primary text-primary-foreground"
                              : "border border-primary text-primary",
                          )}
                        >
                          {c.pinned ? (
                            <Pin className="size-3 fill-current" />
                          ) : (
                            i + 1
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">
                            <span className="tabular-nums">
                              {formatTimestamp(c.playback.startMs)}–
                              {formatTimestamp(c.playback.endMs)}
                            </span>{" "}
                            ·{" "}
                            <span className={cn(elsewhere && "text-primary")}>
                              {c.title}
                            </span>
                          </p>
                          {c.clip && (
                            <p className="text-xs text-muted-foreground">
                              Uses your approved clip “{c.clip.title}”
                            </p>
                          )}
                          <p className="mt-1 line-clamp-2 text-[13px] text-foreground/80">
                            {c.cues[0]?.description ?? ""}
                          </p>
                        </div>
                      </div>
                    </button>
                    <div className="mt-2 flex flex-wrap items-center gap-2 pl-8">
                      <PathChips c={c} />
                      {c.support?.status === "supported" && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-green-700 dark:text-green-400">
                          <BadgeCheck className="size-3.5" /> Evidence confirmed
                        </span>
                      )}
                      {c.support?.status === "unsupported" && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-yellow-800 dark:text-yellow-300">
                          <CircleSlash className="size-3.5" /> Weak evidence: no
                          student card
                        </span>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5 pl-8">
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8"
                        onClick={() => onPreview(c)}
                      >
                        <Play className="size-3.5" /> Preview
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8"
                        onClick={() => onTrim(c)}
                      >
                        <Scissors className="size-3.5" />{" "}
                        {elsewhere ? "Open & trim" : "Trim"}
                      </Button>
                      {result.context || result.query ? (
                        c.pinned ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8"
                            onClick={() => onDecide(c, "CLEAR")}
                          >
                            <PinOff className="size-3.5" /> Unpin
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8"
                            onClick={() => onDecide(c, "PINNED")}
                          >
                            <Pin className="size-3.5" /> Pin for “
                            {result.context || result.query.slice(0, 24)}”
                          </Button>
                        )
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 text-muted-foreground"
                        onClick={() => onDecide(c, "DISMISSED")}
                      >
                        <X className="size-3.5" /> Dismiss
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {d && (
            <details className="text-[11px] text-muted-foreground">
              <summary className="cursor-pointer">
                How this was searched
              </summary>
              <ul className="mt-1 space-y-0.5 tabular-nums">
                <li>
                  Words (SQLite FTS5, class-scoped): {d.lexical.status}
                  {d.lexical.ms !== undefined ? ` · ${d.lexical.ms} ms` : ""}
                </li>
                <li>
                  Meaning (Tencent WeMM text vectors, model host):{" "}
                  {d.text.status}
                  {d.text.detail ? ` · ${d.text.detail}` : ""}
                  {d.encoder ? ` · encoder ${d.encoder}` : ""}
                </li>
                <li>
                  Picture + sound (WeMM audio/video vectors): {d.media.status}
                  {d.media.detail ? ` · ${d.media.detail}` : ""}
                </li>
                <li>
                  Fusion: reciprocal rank, 1/(10+rank), top 10 per path, starts
                  ≥ 20 s apart, five kept
                </li>
                <li>
                  Qwen4 reading order: {d.rerank.status}
                  {d.rerank.detail ? ` · ${d.rerank.detail}` : ""}
                  {d.rerank.ms ? ` · ${d.rerank.ms} ms` : ""}
                </li>
                <li>
                  Support check on #1: {d.support.status}
                  {d.support.detail ? ` · ${d.support.detail}` : ""}
                </li>
                <li>
                  Playback: window ± 10 s, at most 40 s · ranking{" "}
                  {d.rankingVersion}
                </li>
              </ul>
            </details>
          )}
        </div>
      )}

      {!result && !loading && !error && (
        <p className="text-sm text-muted-foreground">
          Search every lesson in this class at once. Matches appear here and as
          numbered bands on the timeline, with the reason each one was found.
        </p>
      )}
    </div>
  );
}
