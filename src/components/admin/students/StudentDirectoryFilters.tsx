"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Atom,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Clock,
  KeyRound,
  Layers,
  MessageSquare,
  MessagesSquare,
  Search,
  Star,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  buildStudentDirectorySearchParams,
  MAX_SELECTED_QUIZZES,
  STUDENT_FEATURE_LABELS,
  STUDENT_FEATURES,
  STUDENT_SORT_LABELS,
  STUDENT_SORTS,
  type ConsentFilter,
  type MatchMode,
  type StudentDirectoryClassOption,
  type StudentDirectoryParams,
  type StudentDirectoryQuizOption,
  type StudentFeatureKey,
  type StudentSort,
} from "@/lib/student-timeline";
import {
  MAX_SELECTED_TAGS,
  type ResearchTagFilterOption,
} from "@/lib/research-annotations";
import { ResearchTagFilterBar } from "@/components/admin/annotations/ResearchTagFilterBar";

const FEATURE_ICONS: Record<StudentFeatureKey, React.ReactNode> = {
  quiz_completed: <CheckCircle2 className="size-3.5" />,
  quiz_in_progress: <Clock className="size-3.5" />,
  quiz_alternative: <Layers className="size-3.5" />,
  simulation: <Atom className="size-3.5" />,
  material: <BookOpen className="size-3.5" />,
  replay: <Video className="size-3.5" />,
  coach: <MessageSquare className="size-3.5" />,
  assistant: <MessagesSquare className="size-3.5" />,
  feedback: <Star className="size-3.5" />,
  survey: <ClipboardList className="size-3.5" />,
};

function QuizPickerSection({
  quizzes,
  selectedQuizIds,
  quizMatch,
  onToggleQuiz,
  onMatchModeChange,
}: {
  quizzes: StudentDirectoryQuizOption[];
  selectedQuizIds: string[];
  quizMatch: MatchMode;
  onToggleQuiz: (quizId: string) => void;
  onMatchModeChange: (mode: MatchMode) => void;
}) {
  const [quizSearch, setQuizSearch] = useState("");
  const quizById = new Map(quizzes.map((quiz) => [quiz.id, quiz]));
  const needle = quizSearch.trim().toLowerCase();
  const filteredQuizzes = needle
    ? quizzes.filter(
        (quiz) =>
          quiz.name.toLowerCase().includes(needle) ||
          (quiz.context?.toLowerCase().includes(needle) ?? false),
      )
    : quizzes;

  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          Participated quizzes
          {selectedQuizIds.length > 0 &&
            ` (${selectedQuizIds.length} selected)`}
        </span>
        {selectedQuizIds.length >= 2 && (
          <div
            role="group"
            aria-label="Quiz match mode"
            className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs"
          >
            {(["any", "all"] as MatchMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={quizMatch === mode}
                onClick={() => onMatchModeChange(mode)}
                className={cn(
                  "rounded px-2 py-0.5 font-medium transition-colors",
                  quizMatch === mode
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "any" ? "Any selected" : "All selected"}
              </button>
            ))}
          </div>
        )}
      </div>

      {selectedQuizIds.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {selectedQuizIds.map((id) => {
            const quiz = quizById.get(id);
            return (
              <Badge
                key={id}
                variant="secondary"
                className="gap-1 pr-1 text-xs"
              >
                <span>{quiz?.name ?? "Unknown quiz"}</span>
                <button
                  type="button"
                  aria-label={`Remove quiz ${quiz?.name ?? id}`}
                  onClick={() => onToggleQuiz(id)}
                  className="rounded-full p-0.5 hover:bg-muted-foreground/20"
                >
                  <X className="size-3" />
                </button>
              </Badge>
            );
          })}
        </div>
      )}

      <details className="rounded-md border bg-background">
        <summary className="cursor-pointer select-none px-3 py-2 text-sm text-muted-foreground hover:text-foreground">
          Choose quizzes to filter by ({quizzes.length} available)
        </summary>
        <div className="space-y-2 border-t p-3">
          <Input
            value={quizSearch}
            onChange={(e) => setQuizSearch(e.target.value)}
            placeholder="Filter quiz list by name or class…"
            aria-label="Filter quiz list"
            className="h-8 text-sm"
          />
          {selectedQuizIds.length >= MAX_SELECTED_QUIZZES && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Maximum of {MAX_SELECTED_QUIZZES} quizzes selected. Deselect one
              to add another.
            </p>
          )}
          <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
            {filteredQuizzes.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                No quizzes match &ldquo;{quizSearch}&rdquo;.
              </p>
            ) : (
              filteredQuizzes.map((quiz) => {
                const checked = selectedQuizIds.includes(quiz.id);
                const disabled =
                  !checked && selectedQuizIds.length >= MAX_SELECTED_QUIZZES;
                return (
                  <label
                    key={quiz.id}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/50",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={() => onToggleQuiz(quiz.id)}
                        className="size-4 rounded border"
                      />
                      <span className="truncate font-medium">{quiz.name}</span>
                      {quiz.context && (
                        <span className="truncate text-xs text-muted-foreground">
                          · {quiz.context}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {quiz.participantCount}{" "}
                      {quiz.participantCount === 1 ? "student" : "students"}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </details>
    </div>
  );
}

function FeatureFilterSection({
  features,
  featureMatch,
  onToggleFeature,
  onMatchModeChange,
}: {
  features: StudentFeatureKey[];
  featureMatch: MatchMode;
  onToggleFeature: (feature: StudentFeatureKey) => void;
  onMatchModeChange: (mode: MatchMode) => void;
}) {
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-medium text-muted-foreground">
            Used features
          </span>
          <span className="ml-2 text-xs text-muted-foreground/80">
            (Simulation, material, and replay filters match recorded,
            consent-gated activity.)
          </span>
        </div>
        {features.length >= 2 && (
          <div
            role="group"
            aria-label="Feature match mode"
            className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs"
          >
            {(["all", "any"] as MatchMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={featureMatch === mode}
                onClick={() => onMatchModeChange(mode)}
                className={cn(
                  "rounded px-2 py-0.5 font-medium transition-colors",
                  featureMatch === mode
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "all" ? "Used all" : "Used any"}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {STUDENT_FEATURES.map((feature) => {
          const active = features.includes(feature);
          return (
            <button
              key={feature}
              type="button"
              aria-pressed={active}
              onClick={() => onToggleFeature(feature)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-background text-foreground/80 hover:bg-accent",
              )}
            >
              {FEATURE_ICONS[feature]}
              {STUDENT_FEATURE_LABELS[feature]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function IdentifierLookupForm({
  onFound,
}: {
  onFound: (studentId: string) => void;
}) {
  const [lookupInput, setLookupInput] = useState("");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const identifier = lookupInput.trim();
    if (!identifier) return;
    setLookupError(null);
    setLookupBusy(true);
    try {
      const res = await fetch("/api/admin/students/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setLookupError(err?.error ?? "No matching student found.");
        return;
      }
      const match = (await res.json()) as { studentId: string };
      onFound(match.studentId);
    } catch {
      setLookupError("Could not complete lookup. Please try again.");
    } finally {
      setLookupBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-wrap items-center gap-1.5"
    >
      <label htmlFor="student-id-lookup" className="sr-only">
        Jump directly by UGA 811 ID or study code
      </label>
      <div className="relative">
        <KeyRound className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="student-id-lookup"
          value={lookupInput}
          onChange={(e) => {
            setLookupInput(e.target.value);
            if (lookupError) setLookupError(null);
          }}
          placeholder="Jump by 811 ID or Study Code…"
          className="h-8 w-56 pl-8 text-xs"
        />
      </div>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={lookupBusy || !lookupInput.trim()}
      >
        {lookupBusy ? "Finding…" : "Jump"}
      </Button>
      {lookupError && (
        <span role="alert" className="text-xs text-destructive">
          {lookupError}
        </span>
      )}
    </form>
  );
}

export function StudentDirectoryFilters({
  params,
  classes,
  quizzes,
  tags,
  canEdit,
  canManageTags,
}: {
  params: StudentDirectoryParams;
  classes: StudentDirectoryClassOption[];
  quizzes: StudentDirectoryQuizOption[];
  tags: ResearchTagFilterOption[];
  canEdit: boolean;
  canManageTags: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [optimistic, setOptimistic] = useOptimistic(params);

  const [prevParamsQ, setPrevParamsQ] = useState(params.q);
  const [q, setQ] = useState(params.q);
  if (params.q !== prevParamsQ) {
    setPrevParamsQ(params.q);
    setQ(params.q);
  }

  const navigate = (next: Partial<StudentDirectoryParams>) => {
    const merged: StudentDirectoryParams = {
      ...optimistic,
      ...next,
      page: next.page ?? 1,
    };
    const qs = buildStudentDirectorySearchParams(merged).toString();
    startTransition(() => {
      setOptimistic(merged);
      router.replace(qs ? `/admin/students?${qs}` : "/admin/students");
    });
  };

  const toggleQuiz = (quizId: string) => {
    const exists = optimistic.quizIds.includes(quizId);
    if (exists) {
      navigate({ quizIds: optimistic.quizIds.filter((id) => id !== quizId) });
      return;
    }
    if (optimistic.quizIds.length >= MAX_SELECTED_QUIZZES) return;
    navigate({ quizIds: [...optimistic.quizIds, quizId] });
  };

  const toggleFeature = (feature: StudentFeatureKey) => {
    const exists = optimistic.features.includes(feature);
    navigate({
      features: exists
        ? optimistic.features.filter((f) => f !== feature)
        : [...optimistic.features, feature],
    });
  };

  const toggleTag = (tagId: string) => {
    const exists = optimistic.tagIds.includes(tagId);
    if (exists) {
      navigate({ tagIds: optimistic.tagIds.filter((id) => id !== tagId) });
      return;
    }
    if (optimistic.tagIds.length >= MAX_SELECTED_TAGS) return;
    navigate({ tagIds: [...optimistic.tagIds, tagId] });
  };

  const hasActiveFilters = Boolean(
    optimistic.q ||
    optimistic.classId ||
    optimistic.quizIds.length > 0 ||
    optimistic.features.length > 0 ||
    optimistic.tagIds.length > 0 ||
    optimistic.hasDescription ||
    optimistic.consent !== "all" ||
    optimistic.excludePromptExempt ||
    optimistic.sort !== "lastActive",
  );

  return (
    <div
      className={cn(
        "space-y-4 rounded-lg border bg-card p-4 transition-opacity",
        isPending && "opacity-70",
      )}
    >
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
        <form
          className="space-y-1"
          onSubmit={(e) => {
            e.preventDefault();
            navigate({ q });
          }}
        >
          <label
            htmlFor="student-search"
            className="text-xs font-medium text-muted-foreground"
          >
            Search student
          </label>
          <div className="flex gap-1.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="student-search"
                value={q}
                onChange={(e) => {
                  const next = e.target.value;
                  setQ(next);
                  if (!next.trim() && optimistic.q) navigate({ q: "" });
                }}
                placeholder="Name, email, username, tag, or description…"
                className={cn("pl-8", q && "pr-8")}
              />
              {q && (
                <button
                  type="button"
                  aria-label="Clear student search"
                  onClick={() => {
                    setQ("");
                    if (optimistic.q) navigate({ q: "" });
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <Button type="submit" size="sm" variant="secondary">
              Go
            </Button>
          </div>
        </form>

        <div className="space-y-1">
          <label
            htmlFor="student-class-filter"
            className="text-xs font-medium text-muted-foreground"
          >
            Class
          </label>
          <select
            id="student-class-filter"
            value={optimistic.classId}
            onChange={(e) => navigate({ classId: e.target.value })}
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          >
            <option value="">All classes</option>
            {classes.map((cls) => (
              <option key={cls.id} value={cls.id}>
                {cls.name}
                {cls.disabled ? " (paused)" : ""}
                {cls.researchExcluded ? " (prompt-exempt)" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="student-consent-filter"
            className="text-xs font-medium text-muted-foreground"
          >
            Current IRB consent
          </label>
          <select
            id="student-consent-filter"
            value={optimistic.consent}
            onChange={(e) =>
              navigate({ consent: e.target.value as ConsentFilter })
            }
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          >
            <option value="all">Any status</option>
            <option value="AGREE">Agreed (active form)</option>
            <option value="DECLINE">Declined (active form)</option>
            <option value="NONE">No response (active form)</option>
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="student-sort-filter"
            className="text-xs font-medium text-muted-foreground"
          >
            Sort by
          </label>
          <select
            id="student-sort-filter"
            value={optimistic.sort}
            onChange={(e) => navigate({ sort: e.target.value as StudentSort })}
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          >
            {STUDENT_SORTS.map((sortKey) => (
              <option key={sortKey} value={sortKey}>
                {STUDENT_SORT_LABELS[sortKey]}
              </option>
            ))}
          </select>
        </div>
      </div>

      <QuizPickerSection
        quizzes={quizzes}
        selectedQuizIds={optimistic.quizIds}
        quizMatch={optimistic.quizMatch}
        onToggleQuiz={toggleQuiz}
        onMatchModeChange={(mode) => navigate({ quizMatch: mode })}
      />

      <FeatureFilterSection
        features={optimistic.features}
        featureMatch={optimistic.featureMatch}
        onToggleFeature={toggleFeature}
        onMatchModeChange={(mode) => navigate({ featureMatch: mode })}
      />

      <ResearchTagFilterBar
        tags={tags}
        selectedTagIds={optimistic.tagIds}
        tagMatch={optimistic.tagMatch}
        hasDescription={optimistic.hasDescription}
        onToggleTag={toggleTag}
        onMatchModeChange={(mode) => navigate({ tagMatch: mode })}
        onHasDescriptionChange={(checked) =>
          navigate({ hasDescription: checked })
        }
        canEdit={canEdit}
        canManageTags={canManageTags}
        className="border-t pt-3"
      />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={optimistic.excludePromptExempt}
              onChange={(e) =>
                navigate({ excludePromptExempt: e.target.checked })
              }
              className="size-3.5 rounded border"
            />
            Exclude prompt-exempt students (enrolled only in research-excluded
            classes)
          </label>
          {hasActiveFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setQ("");
                startTransition(() => {
                  setOptimistic({
                    ...optimistic,
                    q: "",
                    classId: "",
                    quizIds: [],
                    quizMatch: "any",
                    features: [],
                    featureMatch: "all",
                    tagIds: [],
                    tagMatch: "any",
                    hasDescription: false,
                    consent: "all",
                    excludePromptExempt: false,
                    sort: "lastActive",
                    page: 1,
                  });
                  router.replace("/admin/students");
                });
              }}
            >
              Clear all filters
            </Button>
          )}
        </div>

        <IdentifierLookupForm
          onFound={(studentId) => router.push(`/admin/students/${studentId}`)}
        />
      </div>
    </div>
  );
}
