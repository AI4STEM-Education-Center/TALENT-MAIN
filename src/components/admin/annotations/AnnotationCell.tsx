"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Pencil, Plus, Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type {
  ResearchAnnotationSummary,
  ResearchAnnotationTargetType,
  ResearchTagSummary,
} from "@/lib/research-annotations";
import { ResearchTagBadge } from "./ResearchTagBadge";
import { AnnotationEditorBody } from "./AnnotationEditorDialog";

const COMPACT_MAX_VISIBLE_TAGS = 3;

export function AnnotationCell({
  targetType,
  targetId,
  targetLabel,
  annotation,
  tagLinks,
  tagHrefPrefix,
  availableTags,
  canEdit,
  variant = "compact",
  skipRouterRefresh = false,
}: {
  targetType: ResearchAnnotationTargetType;
  targetId: string;
  targetLabel: string;
  annotation: ResearchAnnotationSummary;
  tagLinks?: Record<string, string>;
  tagHrefPrefix?: string;
  availableTags: ResearchTagSummary[];
  canEdit: boolean;
  variant?: "compact" | "header";
  skipRouterRefresh?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  // In header mode (skipRouterRefresh=true), keep local state so saving does not
  // reload the paginated timeline behind the header. In list mode, useOptimistic
  // shows the saved result immediately until router.refresh() resolves.
  const [localAnnotation, setLocalAnnotation] = useState(annotation);
  const [localAvailableTags, setLocalAvailableTags] = useState(availableTags);
  const [optimisticAnnotation, setOptimisticAnnotation] =
    useOptimistic(annotation);

  const displayed = skipRouterRefresh ? localAnnotation : optimisticAnnotation;
  const editorTags = skipRouterRefresh ? localAvailableTags : availableTags;

  const handleSaved = (
    nextAnnotation: ResearchAnnotationSummary,
    createdTags: ResearchTagSummary[],
  ) => {
    if (skipRouterRefresh) {
      setLocalAnnotation(nextAnnotation);
      if (createdTags.length > 0) {
        setLocalAvailableTags((prev) => {
          const byId = new Map(prev.map((t) => [t.id, t]));
          for (const tag of createdTags) byId.set(tag.id, tag);
          return [...byId.values()].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
        });
      }
      return;
    }

    startTransition(() => {
      setOptimisticAnnotation(nextAnnotation);
      router.refresh();
    });
  };

  const handleClose = (uncommittedCreatedTags: ResearchTagSummary[]) => {
    setOpen(false);
    if (uncommittedCreatedTags.length === 0) return;
    if (skipRouterRefresh) {
      setLocalAvailableTags((prev) => {
        const byId = new Map(prev.map((t) => [t.id, t]));
        for (const tag of uncommittedCreatedTags) byId.set(tag.id, tag);
        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
      });
      return;
    }
    startTransition(() => {
      router.refresh();
    });
  };

  const resolveTagHref = (tagId: string) =>
    tagLinks?.[tagId] ??
    (tagHrefPrefix
      ? `${tagHrefPrefix}${encodeURIComponent(tagId)}`
      : undefined);

  const hasTags = displayed.tags.length > 0;
  const hasDescription = displayed.description.length > 0;
  const isEmpty = !hasTags && !hasDescription;

  if (variant === "header") {
    return (
      <div
        className={cn(
          "rounded-lg border bg-card p-3.5 transition-opacity",
          isPending && "opacity-70",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <Tag className="size-3.5" />
                Research tags &amp; description
              </span>
              {hasTags ? (
                displayed.tags.map((tag) => (
                  <ResearchTagBadge
                    key={tag.id}
                    tag={tag}
                    href={resolveTagHref(tag.id)}
                  />
                ))
              ) : (
                <span className="text-xs text-muted-foreground">No tags</span>
              )}
            </div>
            {hasDescription ? (
              <p className="whitespace-pre-wrap break-words text-sm text-foreground">
                {displayed.description}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No research description recorded yet.
              </p>
            )}
          </div>

          {canEdit && (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={`Edit tags and description for ${targetLabel}`}
                >
                  {isEmpty ? (
                    <>
                      <Plus className="size-3.5" /> Add tag / description
                    </>
                  ) : (
                    <>
                      <Pencil className="size-3.5" /> Edit
                    </>
                  )}
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-lg">
                <AnnotationEditorBody
                  targetType={targetType}
                  targetId={targetId}
                  targetLabel={targetLabel}
                  initialAnnotation={displayed}
                  initialAvailableTags={editorTags}
                  onSaved={handleSaved}
                  onClose={handleClose}
                />
              </DialogContent>
            </Dialog>
          )}
        </div>
      </div>
    );
  }

  const visibleTags = displayed.tags.slice(0, COMPACT_MAX_VISIBLE_TAGS);
  const hiddenTagCount = displayed.tags.length - visibleTags.length;

  return (
    <div
      className={cn(
        "space-y-1.5 transition-opacity",
        isPending && "opacity-70",
      )}
    >
      {hasTags && (
        <div className="flex flex-wrap items-center gap-1">
          {visibleTags.map((tag) => (
            <ResearchTagBadge
              key={tag.id}
              tag={tag}
              href={resolveTagHref(tag.id)}
            />
          ))}
          {hiddenTagCount > 0 && (
            <span className="rounded-full border px-1.5 py-0.5 text-[11px] text-muted-foreground">
              +{hiddenTagCount}
            </span>
          )}
        </div>
      )}

      {hasDescription && (
        <p className="line-clamp-2 break-words text-xs text-muted-foreground">
          {displayed.description}
        </p>
      )}

      {canEdit ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Edit tags and description for ${targetLabel}`}
              className="h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
            >
              {isEmpty ? (
                <>
                  <Plus className="size-3" /> Add tag / description
                </>
              ) : (
                <>
                  <Pencil className="size-3" /> Edit
                </>
              )}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-lg">
            <AnnotationEditorBody
              targetType={targetType}
              targetId={targetId}
              targetLabel={targetLabel}
              initialAnnotation={displayed}
              initialAvailableTags={editorTags}
              onSaved={handleSaved}
              onClose={() => setOpen(false)}
            />
          </DialogContent>
        </Dialog>
      ) : (
        isEmpty && <span className="text-xs text-muted-foreground">—</span>
      )}
    </div>
  );
}
