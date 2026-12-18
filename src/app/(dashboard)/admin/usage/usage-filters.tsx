"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { buildAdminUsageHref } from "@/lib/admin-usage-params";
import {
  MAX_SELECTED_TAGS,
  type ResearchTagFilterOption,
  type TagFilterMatchMode,
} from "@/lib/research-annotations";
import { ResearchTagFilterBar } from "@/components/admin/annotations/ResearchTagFilterBar";

const DEFAULT_KIND = "results";

/**
 * Filter form + research tag bar for the usage records page.
 *
 * The text/activity fields live inside a GET `<form>` so Enter or "Apply
 * filters" submits cleanly, with hidden inputs preserving active tag filters.
 * The tag filter bar lives outside the `<form>` (so Enter in its tag search
 * never submits the GET form) and merges toggles against the applied `kind`
 * and `q` props via `useOptimistic`.
 */
export function UsageFilters({
  kinds,
  kind,
  q,
  classId,
  studentId,
  tagIds,
  tagMatch,
  hasDescription,
  tags,
  canEdit,
  canManageTags,
}: {
  kinds: Record<string, string>;
  kind: string;
  q: string;
  classId: string;
  studentId: string;
  tagIds: string[];
  tagMatch: TagFilterMatchMode;
  hasDescription: boolean;
  tags: ResearchTagFilterOption[];
  canEdit: boolean;
  canManageTags: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [prevKind, setPrevKind] = useState(kind);
  const [kindValue, setKindValue] = useState(kind);
  if (kind !== prevKind) {
    setPrevKind(kind);
    setKindValue(kind);
  }

  const [prevQ, setPrevQ] = useState(q);
  const [query, setQuery] = useState(q);
  if (q !== prevQ) {
    setPrevQ(q);
    setQuery(q);
  }

  const [optimistic, setOptimistic] = useOptimistic({
    tagIds,
    tagMatch,
    hasDescription,
  });

  const navigateTags = (
    next: Partial<{
      tagIds: string[];
      tagMatch: TagFilterMatchMode;
      hasDescription: boolean;
    }>,
  ) => {
    const merged = {
      ...optimistic,
      ...next,
    };
    const href = buildAdminUsageHref({
      kind,
      q,
      classId,
      studentId,
      tagIds: merged.tagIds,
      tagMatch: merged.tagMatch,
      hasDescription: merged.hasDescription,
      page: 1,
    });
    startTransition(() => {
      setOptimistic(merged);
      router.replace(href);
    });
  };

  const toggleTag = (tagId: string) => {
    const exists = optimistic.tagIds.includes(tagId);
    if (exists) {
      navigateTags({
        tagIds: optimistic.tagIds.filter((id) => id !== tagId),
      });
      return;
    }
    if (optimistic.tagIds.length >= MAX_SELECTED_TAGS) return;
    navigateTags({ tagIds: [...optimistic.tagIds, tagId] });
  };

  const clear = () => {
    setKindValue(DEFAULT_KIND);
    setQuery("");
    startTransition(() => {
      setOptimistic({ tagIds: [], tagMatch: "any", hasDescription: false });
      router.push("/admin/usage");
    });
  };

  return (
    <div
      className={cn(
        "space-y-4 rounded-lg border bg-card p-4 transition-opacity",
        isPending && "opacity-70",
      )}
    >
      <form className="flex flex-wrap items-end gap-3" action="/admin/usage">
        <label className="grid gap-1 text-sm">
          Activity
          <select
            name="kind"
            value={kindValue}
            onChange={(event) => setKindValue(event.target.value)}
            className="h-9 rounded-md border bg-background px-3"
          >
            {Object.entries(kinds).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm min-w-60 flex-1 max-w-sm">
          Student, tag, or description
          <Input
            name="q"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search student, tag, or description…"
          />
        </label>
        {classId && <input type="hidden" name="classId" value={classId} />}
        {studentId && (
          <input type="hidden" name="studentId" value={studentId} />
        )}
        {optimistic.tagIds.length > 0 && (
          <input
            type="hidden"
            name="tagId"
            value={optimistic.tagIds.join(",")}
          />
        )}
        {optimistic.tagIds.length > 0 && optimistic.tagMatch !== "any" && (
          <input type="hidden" name="tagMatch" value={optimistic.tagMatch} />
        )}
        {optimistic.hasDescription && (
          <input type="hidden" name="hasDescription" value="1" />
        )}
        <Button type="submit">Apply filters</Button>
        <Button type="button" variant="ghost" onClick={clear}>
          Clear
        </Button>
      </form>

      <ResearchTagFilterBar
        tags={tags}
        selectedTagIds={optimistic.tagIds}
        tagMatch={optimistic.tagMatch}
        hasDescription={optimistic.hasDescription}
        onToggleTag={toggleTag}
        onMatchModeChange={(mode) => navigateTags({ tagMatch: mode })}
        onHasDescriptionChange={(checked) =>
          navigateTags({ hasDescription: checked })
        }
        canEdit={canEdit}
        canManageTags={canManageTags}
        className="border-t pt-3"
      />
    </div>
  );
}
