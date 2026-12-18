"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  MAX_SELECTED_TAGS,
  type ResearchTagFilterOption,
  type TagFilterMatchMode,
} from "@/lib/research-annotations";
import { ResearchTagBadge } from "./ResearchTagBadge";
import { ManageTagsDialog } from "./ManageTagsDialog";

export function ResearchTagFilterBar({
  tags,
  selectedTagIds,
  tagMatch,
  hasDescription,
  onToggleTag,
  onMatchModeChange,
  onHasDescriptionChange,
  canEdit,
  canManageTags,
  className,
}: {
  tags: ResearchTagFilterOption[];
  selectedTagIds: readonly string[];
  tagMatch: TagFilterMatchMode;
  hasDescription: boolean;
  onToggleTag: (tagId: string) => void;
  onMatchModeChange: (mode: TagFilterMatchMode) => void;
  onHasDescriptionChange: (checked: boolean) => void;
  canEdit: boolean;
  canManageTags: boolean;
  className?: string;
}) {
  const [tagFilterSearch, setTagFilterSearch] = useState("");
  const needle = tagFilterSearch.trim().toLowerCase();
  const visibleTags = needle
    ? tags.filter((tag) => tag.name.toLowerCase().includes(needle))
    : tags;

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-medium text-muted-foreground">
            Research tags
            {selectedTagIds.length > 0 &&
              ` (${selectedTagIds.length} selected)`}
          </span>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={hasDescription}
              onChange={(e) => onHasDescriptionChange(e.target.checked)}
              className="size-3.5 rounded border"
            />
            With description
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedTagIds.length >= 2 && (
            <div
              role="group"
              aria-label="Tag match mode"
              className="inline-flex rounded-md border bg-muted/40 p-0.5 text-xs"
            >
              {(["any", "all"] as TagFilterMatchMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={tagMatch === mode}
                  onClick={() => onMatchModeChange(mode)}
                  className={cn(
                    "rounded px-2 py-0.5 font-medium transition-colors",
                    tagMatch === mode
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {mode === "any" ? "Any selected" : "All selected"}
                </button>
              ))}
            </div>
          )}

          <ManageTagsDialog
            tags={tags}
            canEdit={canEdit}
            canManageTags={canManageTags}
          />
        </div>
      </div>

      {tags.length > 10 && (
        <Input
          value={tagFilterSearch}
          onChange={(e) => setTagFilterSearch(e.target.value)}
          placeholder="Filter tag list…"
          aria-label="Filter tag list"
          className="h-8 max-w-xs text-xs"
        />
      )}

      {selectedTagIds.length >= MAX_SELECTED_TAGS && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          Maximum of {MAX_SELECTED_TAGS} tags selected. Deselect one to add
          another.
        </p>
      )}

      {tags.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No research tags yet. Add a tag on any row or open Manage tags to
          create one.
        </p>
      ) : visibleTags.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No tags match &ldquo;{tagFilterSearch}&rdquo;.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {visibleTags.map((tag) => {
            const active = selectedTagIds.includes(tag.id);
            const atLimit =
              !active && selectedTagIds.length >= MAX_SELECTED_TAGS;
            return (
              <ResearchTagBadge
                key={tag.id}
                tag={tag}
                active={active}
                disabled={atLimit}
                count={tag.count}
                onClick={() => onToggleTag(tag.id)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
