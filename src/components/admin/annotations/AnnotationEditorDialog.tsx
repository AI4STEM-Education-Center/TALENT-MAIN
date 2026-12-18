"use client";

import { useRef, useState } from "react";
import { Check, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_TAG_NAME_LENGTH,
  MAX_TAGS_PER_ANNOTATION,
  normalizeTagKey,
  normalizeTagName,
  RESEARCH_TAG_COLOR_LABELS,
  RESEARCH_TAG_COLORS,
  RESEARCH_TAG_SWATCH_CLASSES,
  type ResearchAnnotationSummary,
  type ResearchAnnotationTargetType,
  type ResearchTagColor,
  type ResearchTagSummary,
} from "@/lib/research-annotations";
import { ResearchTagBadge } from "./ResearchTagBadge";

function remainingCharAnnouncement(remaining: number): string {
  if (remaining <= 0) return "Description character limit reached.";
  if (remaining <= 20) return `${remaining} characters remaining.`;
  if (remaining <= 100) return "100 or fewer characters remaining.";
  return "";
}

type PostTagOutcome =
  { kind: "ok"; tag: ResearchTagSummary } | { kind: "error"; message: string };

async function postResearchTag(
  name: string,
  color: ResearchTagColor,
): Promise<PostTagOutcome> {
  const res = await fetch("/api/admin/research-tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color }),
  });

  if (res.status === 409) {
    const conflict = (await res.json().catch(() => null)) as {
      existingTag?: ResearchTagSummary;
      error?: string;
    } | null;
    if (conflict?.existingTag) return { kind: "ok", tag: conflict.existingTag };
    return { kind: "error", message: conflict?.error ?? "Tag already exists." };
  }

  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    return { kind: "error", message: err?.error ?? "Could not create tag." };
  }

  const data = (await res.json()) as { tag?: ResearchTagSummary };
  if (!data.tag) return { kind: "error", message: "Could not create tag." };
  return { kind: "ok", tag: data.tag };
}

type PutAnnotationOutcome =
  | { kind: "ok"; annotation: ResearchAnnotationSummary }
  | {
      kind: "conflict";
      currentAnnotation?: ResearchAnnotationSummary;
      message: string;
    }
  | { kind: "error"; message: string };

async function putResearchAnnotation(payload: {
  targetType: ResearchAnnotationTargetType;
  targetId: string;
  description: string;
  tagIds: string[];
  expectedRevision: string | null;
}): Promise<PutAnnotationOutcome> {
  const res = await fetch("/api/admin/research-annotations", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (res.status === 409) {
    const conflict = (await res.json().catch(() => null)) as {
      currentAnnotation?: ResearchAnnotationSummary;
      error?: string;
    } | null;
    return {
      kind: "conflict",
      currentAnnotation: conflict?.currentAnnotation,
      message:
        conflict?.error ??
        "This annotation was updated by someone else. Loaded the latest version — review and save again.",
    };
  }

  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    return {
      kind: "error",
      message: err?.error ?? "Could not save tags and description.",
    };
  }

  const data = (await res.json()) as {
    annotation?: ResearchAnnotationSummary;
  };
  if (!data.annotation) {
    return { kind: "error", message: "Could not save tags and description." };
  }
  return { kind: "ok", annotation: data.annotation };
}

function TagColorSwatchGroup({
  value,
  onChange,
  ariaLabel,
}: {
  value: ResearchTagColor;
  onChange: (color: ResearchTagColor) => void;
  ariaLabel: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="flex flex-wrap items-center gap-1.5"
    >
      {RESEARCH_TAG_COLORS.map((color) => {
        const selected = value === color;
        return (
          <button
            key={color}
            type="button"
            aria-label={`Color ${RESEARCH_TAG_COLOR_LABELS[color]}`}
            aria-pressed={selected}
            onClick={() => onChange(color)}
            className={cn(
              "flex size-5 items-center justify-center rounded-full transition-transform",
              RESEARCH_TAG_SWATCH_CLASSES[color],
              selected
                ? "ring-2 ring-foreground ring-offset-2 ring-offset-background scale-110"
                : "opacity-75 hover:opacity-100",
            )}
          >
            {selected && <Check className="size-3 text-white" />}
          </button>
        );
      })}
    </div>
  );
}

function CreateTagInlineForm({
  atTagLimit,
  creatingTag,
  onSubmitTag,
}: {
  atTagLimit: boolean;
  creatingTag: boolean;
  onSubmitTag: (name: string, color: ResearchTagColor) => Promise<boolean>;
}) {
  const [newTagName, setNewTagName] = useState("");
  const [newTagColor, setNewTagColor] = useState<ResearchTagColor>("blue");
  const submittingRef = useRef(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || creatingTag) return;
    const cleaned = normalizeTagName(newTagName);
    if (!cleaned) return;
    submittingRef.current = true;
    try {
      const ok = await onSubmitTag(cleaned, newTagColor);
      if (ok) setNewTagName("");
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-2 rounded-md border border-dashed p-2.5"
    >
      <span className="block text-xs font-medium text-muted-foreground">
        Create new tag
      </span>
      <div className="flex gap-1.5">
        <Input
          value={newTagName}
          onChange={(e) => setNewTagName(e.target.value)}
          placeholder="New tag name…"
          aria-label="New tag name"
          maxLength={MAX_TAG_NAME_LENGTH}
          disabled={atTagLimit}
          className="h-8 flex-1 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={creatingTag || atTagLimit || !normalizeTagName(newTagName)}
          className="h-8 text-xs"
        >
          {creatingTag ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Plus className="size-3.5" />
          )}
          Create &amp; add
        </Button>
      </div>
      {atTagLimit && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">
          Maximum of {MAX_TAGS_PER_ANNOTATION} tags reached. Remove a tag to add
          another.
        </p>
      )}
      <TagColorSwatchGroup
        value={newTagColor}
        onChange={setNewTagColor}
        ariaLabel="New tag color"
      />
    </form>
  );
}

function ExistingTagsPicker({
  availableTags,
  selectedIds,
  atTagLimit,
  onToggleTag,
}: {
  availableTags: ResearchTagSummary[];
  selectedIds: readonly string[];
  atTagLimit: boolean;
  onToggleTag: (tagId: string) => void;
}) {
  const [tagSearch, setTagSearch] = useState("");
  if (availableTags.length === 0) return null;

  const searchNeedle = tagSearch.trim().toLowerCase();
  const filteredTags = searchNeedle
    ? availableTags.filter((tag) =>
        tag.name.toLowerCase().includes(searchNeedle),
      )
    : availableTags;

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-2.5">
      {availableTags.length > 6 && (
        <Input
          value={tagSearch}
          onChange={(e) => setTagSearch(e.target.value)}
          placeholder="Filter existing tags…"
          aria-label="Filter existing tags"
          className="h-8 text-xs"
        />
      )}
      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
        {filteredTags.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No existing tags match &ldquo;{tagSearch}&rdquo;.
          </p>
        ) : (
          filteredTags.map((tag) => {
            const active = selectedIds.includes(tag.id);
            return (
              <ResearchTagBadge
                key={tag.id}
                tag={tag}
                active={active}
                disabled={!active && atTagLimit}
                onClick={() => onToggleTag(tag.id)}
              />
            );
          })
        )}
      </div>
    </div>
  );
}

function AnnotationDescriptionField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const remainingChars = MAX_DESCRIPTION_LENGTH - value.length;
  const nearLimit = remainingChars <= 100;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className="text-xs font-medium text-muted-foreground"
        >
          Description
        </label>
        <span
          className={cn(
            "text-[11px] tabular-nums",
            nearLimit
              ? "text-amber-700 dark:text-amber-400"
              : "text-muted-foreground",
          )}
        >
          {value.length} / {MAX_DESCRIPTION_LENGTH}
        </span>
        <span className="sr-only" aria-live="polite">
          {remainingCharAnnouncement(remainingChars)}
        </span>
      </div>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Add a research description…"
        maxLength={MAX_DESCRIPTION_LENGTH}
        rows={4}
        className="text-sm"
      />
    </div>
  );
}

export function AnnotationEditorBody({
  targetType,
  targetId,
  targetLabel,
  initialAnnotation,
  initialAvailableTags,
  onSaved,
  onClose,
}: {
  targetType: ResearchAnnotationTargetType;
  targetId: string;
  targetLabel: string;
  initialAnnotation: ResearchAnnotationSummary;
  initialAvailableTags: ResearchTagSummary[];
  onSaved: (
    nextAnnotation: ResearchAnnotationSummary,
    createdTags: ResearchTagSummary[],
  ) => void;
  onClose: (createdTags: ResearchTagSummary[]) => void;
}) {
  const [availableTags, setAvailableTags] = useState<ResearchTagSummary[]>(
    () => {
      const byId = new Map<string, ResearchTagSummary>();
      for (const tag of initialAvailableTags) byId.set(tag.id, tag);
      for (const tag of initialAnnotation.tags) byId.set(tag.id, tag);
      return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
    },
  );
  const createdTagsRef = useRef<ResearchTagSummary[]>([]);
  const expectedRevisionRef = useRef<string | null>(initialAnnotation.revision);
  const savingRef = useRef(false);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialAnnotation.tags.map((t) => t.id),
  );
  const [description, setDescription] = useState(initialAnnotation.description);
  const [creatingTag, setCreatingTag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tagsById = new Map(availableTags.map((t) => [t.id, t]));
  const selectedTags = selectedIds
    .map((id) => tagsById.get(id))
    .filter((t): t is ResearchTagSummary => Boolean(t));
  const atTagLimit = selectedIds.length >= MAX_TAGS_PER_ANNOTATION;

  const toggleTag = (tagId: string) => {
    setError(null);
    if (selectedIds.includes(tagId)) {
      setSelectedIds((prev) => prev.filter((id) => id !== tagId));
      return;
    }
    if (selectedIds.length >= MAX_TAGS_PER_ANNOTATION) {
      setError(
        `At most ${MAX_TAGS_PER_ANNOTATION} tags can be assigned to one item.`,
      );
      return;
    }
    setSelectedIds((prev) => (prev.includes(tagId) ? prev : [...prev, tagId]));
  };

  const addCreatedTag = (tag: ResearchTagSummary) => {
    setAvailableTags((prev) => {
      if (prev.some((t) => t.id === tag.id)) return prev;
      return [...prev, tag].sort((a, b) => a.name.localeCompare(b.name));
    });
    if (!createdTagsRef.current.some((t) => t.id === tag.id)) {
      createdTagsRef.current = [...createdTagsRef.current, tag];
    }
    setSelectedIds((prev) =>
      prev.includes(tag.id) || prev.length >= MAX_TAGS_PER_ANNOTATION
        ? prev
        : [...prev, tag.id],
    );
  };

  const handleCreateTag = async (
    cleaned: string,
    color: ResearchTagColor,
  ): Promise<boolean> => {
    if (creatingTag) return false;
    setError(null);
    if (atTagLimit) {
      setError(
        `At most ${MAX_TAGS_PER_ANNOTATION} tags can be assigned to one item. Remove a tag before creating and adding another.`,
      );
      return false;
    }
    const existingLocal = availableTags.find(
      (tag) => normalizeTagKey(tag.name) === normalizeTagKey(cleaned),
    );
    if (existingLocal) {
      if (!selectedIds.includes(existingLocal.id)) toggleTag(existingLocal.id);
      return true;
    }
    setCreatingTag(true);
    try {
      const outcome = await postResearchTag(cleaned, color);
      if (outcome.kind === "error") {
        setError(outcome.message);
        return false;
      }
      addCreatedTag(outcome.tag);
      return true;
    } catch {
      setError("Could not create tag. Please try again.");
      return false;
    } finally {
      setCreatingTag(false);
    }
  };

  const persistAnnotation = async () => {
    if (savingRef.current || saving) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const outcome = await putResearchAnnotation({
        targetType,
        targetId,
        description: description.trim(),
        tagIds: selectedIds,
        expectedRevision: expectedRevisionRef.current,
      });
      if (outcome.kind === "conflict") {
        if (outcome.currentAnnotation) {
          const latest = outcome.currentAnnotation;
          expectedRevisionRef.current = latest.revision;
          setDescription(latest.description);
          setSelectedIds(latest.tags.map((t) => t.id));
          setAvailableTags((prev) => {
            const byId = new Map(prev.map((t) => [t.id, t]));
            for (const tag of latest.tags) byId.set(tag.id, tag);
            return [...byId.values()].sort((a, b) =>
              a.name.localeCompare(b.name),
            );
          });
        }
        setError(outcome.message);
        return;
      }
      if (outcome.kind === "error") {
        setError(outcome.message);
        return;
      }
      onSaved(outcome.annotation, createdTagsRef.current);
      onClose([]);
    } catch {
      setError("Could not save tags and description. Please try again.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const hasDraftContent =
    selectedIds.length > 0 || description.trim().length > 0;

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Edit tags &amp; description</DialogTitle>
        <DialogDescription className="truncate">
          {targetLabel}
        </DialogDescription>
      </DialogHeader>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}

      <div className="space-y-2.5">
        <span className="block text-xs font-medium text-muted-foreground">
          Tags ({selectedIds.length}/{MAX_TAGS_PER_ANNOTATION})
        </span>

        {selectedTags.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {selectedTags.map((tag) => (
              <ResearchTagBadge
                key={tag.id}
                tag={tag}
                onRemove={() => toggleTag(tag.id)}
              />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No tags assigned yet. Select existing tags below or create a new
            one.
          </p>
        )}

        <ExistingTagsPicker
          availableTags={availableTags}
          selectedIds={selectedIds}
          atTagLimit={atTagLimit}
          onToggleTag={toggleTag}
        />

        <CreateTagInlineForm
          atTagLimit={atTagLimit}
          creatingTag={creatingTag}
          onSubmitTag={handleCreateTag}
        />
      </div>

      <AnnotationDescriptionField
        id={`annotation-desc-${targetType}-${targetId}`}
        value={description}
        onChange={setDescription}
      />

      <DialogFooter className="gap-2 sm:justify-between">
        <div>
          {hasDraftContent && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setError(null);
                setSelectedIds([]);
                setDescription("");
              }}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
              Clear fields
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => onClose(createdTagsRef.current)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={saving}
            onClick={persistAnnotation}
          >
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            Save
          </Button>
        </div>
      </DialogFooter>
    </div>
  );
}
