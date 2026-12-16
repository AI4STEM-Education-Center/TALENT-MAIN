"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export type QuizOption = {
  id: string;
  name: string;
  teacherName: string | null;
  classNames: string[];
  questionCount: number;
  completedAttemptCount: number;
  isCopy: boolean;
};

/**
 * Reusable searchable multi-select picker for student completed-quiz filters
 * (used on the Survey Editor for form-level eligibility and on the Post-Survey
 * Email Composer for campaign-level narrowing).
 */
export function QuizPickerField({
  label,
  description,
  selectedIds,
  onChange,
  disabled = false,
  idPrefix = "quiz-picker",
}: {
  label: string;
  description: string;
  selectedIds: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  idPrefix?: string;
}) {
  const [query, setQuery] = useState("");
  const [quizzes, setQuizzes] = useState<QuizOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const selectedKey = selectedIds.join(",");

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams();
        if (query.trim()) params.set("q", query.trim());
        if (selectedKey) params.set("ids", selectedKey);
        fetch(`/api/admin/surveys/quizzes?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
          .then((data: { quizzes?: QuizOption[] }) => {
            if (controller.signal.aborted) return;
            setQuizzes(Array.isArray(data.quizzes) ? data.quizzes : []);
            setLoadError(false);
            setLoading(false);
          })
          .catch(() => {
            if (controller.signal.aborted) return;
            setLoadError(true);
            setLoading(false);
          });
      },
      query ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, selectedKey]);

  const byId = new Map(quizzes.map((q) => [q.id, q]));
  const missingIds = loading ? [] : selectedIds.filter((id) => !byId.has(id));

  function toggleId(id: string) {
    if (disabled) return;
    if (selectedIds.includes(id)) {
      onChange(selectedIds.filter((x) => x !== id));
    } else {
      onChange([...selectedIds, id]);
    }
  }

  return (
    <fieldset className="space-y-2.5 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <legend className="px-1 text-sm font-medium">{label}</legend>
        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{selectedIds.length} selected</Badge>
            {!disabled && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={() => onChange([])}
              >
                Clear
              </Button>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">{description}</p>

      {missingIds.length > 0 && (
        <div className="space-y-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs">
          <p className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-3.5 shrink-0" />
            {missingIds.length === 1
              ? "1 selected quiz no longer exists and will not match any student."
              : `${missingIds.length} selected quizzes no longer exist and will not match any student.`}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {missingIds.map((id) => (
              <span
                key={id}
                className="inline-flex items-center gap-1 rounded border bg-background px-2 py-0.5 font-mono text-[11px]"
              >
                {id}
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remove deleted quiz ${id}`}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => toggleId(id)}
                  >
                    <X className="size-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input
          id={`${idPrefix}-search`}
          aria-label={`Search quizzes for ${label}`}
          placeholder="Search quizzes by name, teacher, or class…"
          className="pl-8 text-sm"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="max-h-60 space-y-1 overflow-y-auto rounded-md border bg-muted/20 p-2">
        {loading ? (
          <p className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading quizzes…
          </p>
        ) : loadError ? (
          <p className="py-4 text-center text-xs text-destructive">
            Couldn&apos;t load quizzes.
          </p>
        ) : quizzes.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            No matching quizzes found.
          </p>
        ) : (
          quizzes.map((quiz) => {
            const checked = selectedIds.includes(quiz.id);
            return (
              <label
                key={quiz.id}
                className={`flex items-start gap-2.5 rounded px-2 py-1.5 text-sm transition-colors ${
                  checked ? "bg-primary/10" : "hover:bg-accent/60"
                } ${disabled ? "cursor-default" : "cursor-pointer"}`}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleId(quiz.id)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium leading-snug">
                      {quiz.name}
                    </span>
                    {quiz.isCopy && (
                      <Badge
                        variant="outline"
                        className="px-1.5 py-0 text-[10px] font-normal"
                      >
                        Copy
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {quiz.teacherName ?? "Global pool"} · {quiz.questionCount}{" "}
                    {quiz.questionCount === 1 ? "question" : "questions"} ·{" "}
                    {quiz.completedAttemptCount} completed{" "}
                    {quiz.completedAttemptCount === 1 ? "attempt" : "attempts"}
                    {quiz.classNames.length > 0
                      ? ` · ${quiz.classNames.join(", ")}`
                      : ""}
                  </p>
                </div>
              </label>
            );
          })
        )}
      </div>
    </fieldset>
  );
}
