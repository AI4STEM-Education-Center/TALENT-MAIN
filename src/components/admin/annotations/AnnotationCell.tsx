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

function mergeUniqueTags(
  baseTags: readonly ResearchTagSummary[],
  extraTags: readonly ResearchTagSummary[],
): ResearchTagSummary[] {
  if (extraTags.length === 0) return [...baseTags];
  const byId = new Map<string, ResearchTagSummary>();
  for (const tag of baseTags) byId.set(tag.id, tag);
  for (const tag of extraTags) byId.set(tag.id, tag);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function resolveTagLink(
  tagId: string,
  tagLinks?: Record<string, string>,
  tagHrefPrefix?: string,
): string | undefined {
  return (
    tagLinks?.[tagId] ??
    (tagHrefPrefix ? `${tagHrefPrefix}${encodeURIComponent(tagId)}` : undefined)
  );
}

function AnnotationEditDialogTrigger({
  open,
  onOpenChange,
  targetType,
  targetId,
  targetLabel,
  displayed,
  editorTags,
  onSaved,
  onClose,
  isEmpty,
  triggerVariant,
  triggerClassName,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  targetType: ResearchAnnotationTargetType;
  targetId: string;
  targetLabel: string;
  displayed: ResearchAnnotationSummary;
  editorTags: ResearchTagSummary[];
  onSaved: (
    nextAnnotation: ResearchAnnotationSummary,
    createdTags: ResearchTagSummary[],
  ) => void;
  onClose: (createdTags: ResearchTagSummary[]) => void;
  isEmpty: boolean;
  triggerVariant: "outline" | "ghost";
  triggerClassName?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant={triggerVariant}
          aria-label={`Edit tags and description for ${targetLabel}`}
          className={triggerClassName}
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
          onSaved={onSaved}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

function AnnotationHeaderView({
  displayed,
  tagLinks,
  tagHrefPrefix,
  isPending,
  trigger,
}: {
  displayed: ResearchAnnotationSummary;
  tagLinks?: Record<string, string>;
  tagHrefPrefix?: string;
  isPending: boolean;
  trigger: React.ReactNode;
}) {
  const hasTags = displayed.tags.length > 0;
  const hasDescription = displayed.description.length > 0;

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
                  href={resolveTagLink(tag.id, tagLinks, tagHrefPrefix)}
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
        {trigger}
      </div>
    </div>
  );
}

function AnnotationCompactView({
  displayed,
  tagLinks,
  tagHrefPrefix,
  isPending,
  canEdit,
  trigger,
}: {
  displayed: ResearchAnnotationSummary;
  tagLinks?: Record<string, string>;
  tagHrefPrefix?: string;
  isPending: boolean;
  canEdit: boolean;
  trigger: React.ReactNode;
}) {
  const visibleTags = displayed.tags.slice(0, COMPACT_MAX_VISIBLE_TAGS);
  const hiddenTagCount = displayed.tags.length - visibleTags.length;
  const hasDescription = displayed.description.length > 0;
  const isEmpty = displayed.tags.length === 0 && !hasDescription;

  return (
    <div
      className={cn(
        "space-y-1.5 transition-opacity",
        isPending && "opacity-70",
      )}
    >
      {visibleTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {visibleTags.map((tag) => (
            <ResearchTagBadge
              key={tag.id}
              tag={tag}
              href={resolveTagLink(tag.id, tagLinks, tagHrefPrefix)}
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

      {canEdit
        ? trigger
        : isEmpty && <span className="text-xs text-muted-foreground">—</span>}
    </div>
  );
}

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

  // In header mode (skipRouterRefresh=true), store only local overrides on top
  // of props so saving does not reload the paginated timeline behind the header.
  const [savedOverride, setSavedOverride] =
    useState<ResearchAnnotationSummary | null>(null);
  const [extraLocalTags, setExtraLocalTags] = useState<ResearchTagSummary[]>(
    [],
  );
  const [optimisticAnnotation, setOptimisticAnnotation] =
    useOptimistic(annotation);

  const displayed = skipRouterRefresh
    ? (savedOverride ?? annotation)
    : optimisticAnnotation;
  const editorTags = skipRouterRefresh
    ? mergeUniqueTags(availableTags, extraLocalTags)
    : availableTags;

  const handleSaved = (
    nextAnnotation: ResearchAnnotationSummary,
    createdTags: ResearchTagSummary[],
  ) => {
    if (skipRouterRefresh) {
      setSavedOverride(nextAnnotation);
      if (createdTags.length > 0) {
        setExtraLocalTags((prev) => mergeUniqueTags(prev, createdTags));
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
      setExtraLocalTags((prev) =>
        mergeUniqueTags(prev, uncommittedCreatedTags),
      );
      return;
    }
    startTransition(() => {
      router.refresh();
    });
  };

  const isEmpty =
    displayed.tags.length === 0 && displayed.description.length === 0;

  const trigger = canEdit ? (
    <AnnotationEditDialogTrigger
      open={open}
      onOpenChange={setOpen}
      targetType={targetType}
      targetId={targetId}
      targetLabel={targetLabel}
      displayed={displayed}
      editorTags={editorTags}
      onSaved={handleSaved}
      onClose={handleClose}
      isEmpty={isEmpty}
      triggerVariant={variant === "header" ? "outline" : "ghost"}
      triggerClassName={
        variant === "header"
          ? undefined
          : "h-6 px-1.5 text-xs text-muted-foreground hover:text-foreground"
      }
    />
  ) : null;

  if (variant === "header") {
    return (
      <AnnotationHeaderView
        displayed={displayed}
        tagLinks={tagLinks}
        tagHrefPrefix={tagHrefPrefix}
        isPending={isPending}
        trigger={trigger}
      />
    );
  }

  return (
    <AnnotationCompactView
      displayed={displayed}
      tagLinks={tagLinks}
      tagHrefPrefix={tagHrefPrefix}
      isPending={isPending}
      canEdit={canEdit}
      trigger={trigger}
    />
  );
}
