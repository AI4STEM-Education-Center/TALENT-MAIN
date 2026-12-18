"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  MAX_TAG_NAME_LENGTH,
  normalizeTagName,
  RESEARCH_TAG_COLOR_LABELS,
  RESEARCH_TAG_COLORS,
  RESEARCH_TAG_SWATCH_CLASSES,
  type ResearchTagColor,
  type ResearchTagFilterOption,
  type ResearchTagSummary,
} from "@/lib/research-annotations";
import { ResearchTagBadge } from "./ResearchTagBadge";

function ManageTagsBody({
  tags,
  canEdit,
  canManageTags,
  onMutated,
}: {
  tags: ResearchTagFilterOption[];
  canEdit: boolean;
  canManageTags: boolean;
  onMutated: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<ResearchTagColor>("blue");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editColor, setEditColor] = useState<ResearchTagColor>("slate");
  const [savingId, setSavingId] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = normalizeTagName(newName);
    if (!cleaned) return;
    setError(null);
    setCreating(true);
    try {
      const res = await fetch("/api/admin/research-tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleaned, color: newColor }),
      });
      const data = (await res.json().catch(() => null)) as {
        tag?: ResearchTagSummary;
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error ?? "Could not create tag.");
        return;
      }
      setNewName("");
      onMutated();
    } catch {
      setError("Could not create tag. Please try again.");
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (tag: ResearchTagFilterOption) => {
    setError(null);
    setConfirmDeleteId(null);
    setEditingId(tag.id);
    setEditName(tag.name);
    setEditColor(tag.color);
  };

  const handleSaveEdit = async (tagId: string) => {
    const cleaned = normalizeTagName(editName);
    if (!cleaned) return;
    setError(null);
    setSavingId(tagId);
    try {
      const res = await fetch(`/api/admin/research-tags/${tagId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleaned, color: editColor }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error ?? "Could not update tag.");
        return;
      }
      setEditingId(null);
      onMutated();
    } catch {
      setError("Could not update tag. Please try again.");
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (tagId: string) => {
    setError(null);
    setDeletingId(tagId);
    try {
      const res = await fetch(`/api/admin/research-tags/${tagId}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error ?? "Could not delete tag.");
        return;
      }
      setConfirmDeleteId(null);
      onMutated();
    } catch {
      setError("Could not delete tag. Please try again.");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <DialogHeader>
        <DialogTitle>Research tags</DialogTitle>
        <DialogDescription>
          Shared tags available across Student Timeline and Student usage
          records.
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

      {canEdit && (
        <form
          onSubmit={handleCreate}
          className="space-y-2 rounded-md border bg-muted/20 p-3"
        >
          <span className="block text-xs font-medium text-muted-foreground">
            Create new tag
          </span>
          <div className="flex gap-1.5">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Tag name…"
              aria-label="New shared tag name"
              maxLength={MAX_TAG_NAME_LENGTH}
              className="h-8 flex-1 text-xs"
            />
            <Button
              type="submit"
              size="sm"
              disabled={creating || !normalizeTagName(newName)}
              className="h-8 text-xs"
            >
              {creating ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Plus className="size-3.5" />
              )}
              Create
            </Button>
          </div>
          <div
            role="group"
            aria-label="New shared tag color"
            className="flex flex-wrap items-center gap-1.5"
          >
            {RESEARCH_TAG_COLORS.map((color) => {
              const selected = newColor === color;
              return (
                <button
                  key={color}
                  type="button"
                  aria-label={`Color ${RESEARCH_TAG_COLOR_LABELS[color]}`}
                  aria-pressed={selected}
                  onClick={() => setNewColor(color)}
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
        </form>
      )}

      <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
        {tags.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            No research tags created yet.
          </p>
        ) : (
          tags.map((tag) => {
            const isEditing = editingId === tag.id;
            const isConfirmingDelete = confirmDeleteId === tag.id;
            const isDeleting = deletingId === tag.id;
            const isSaving = savingId === tag.id;
            const studentNoun = tag.studentCount === 1 ? "student" : "students";
            const usageNoun = tag.usageCount === 1 ? "record" : "records";

            return (
              <div
                key={tag.id}
                className="space-y-2 rounded-md border p-2.5 text-sm"
              >
                {isEditing ? (
                  <div className="space-y-2">
                    <div className="flex gap-1.5">
                      <Input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        aria-label={`Rename tag ${tag.name}`}
                        maxLength={MAX_TAG_NAME_LENGTH}
                        className="h-8 flex-1 text-xs"
                      />
                      <Button
                        type="button"
                        size="sm"
                        disabled={isSaving || !normalizeTagName(editName)}
                        onClick={() => handleSaveEdit(tag.id)}
                        className="h-8 text-xs"
                      >
                        {isSaving ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          "Save"
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isSaving}
                        onClick={() => setEditingId(null)}
                        aria-label="Cancel rename"
                        className="h-8 px-2"
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                    <div
                      role="group"
                      aria-label={`Color for tag ${tag.name}`}
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      {RESEARCH_TAG_COLORS.map((color) => {
                        const selected = editColor === color;
                        return (
                          <button
                            key={color}
                            type="button"
                            aria-label={`Color ${RESEARCH_TAG_COLOR_LABELS[color]}`}
                            aria-pressed={selected}
                            onClick={() => setEditColor(color)}
                            className={cn(
                              "flex size-5 items-center justify-center rounded-full",
                              RESEARCH_TAG_SWATCH_CLASSES[color],
                              selected
                                ? "ring-2 ring-foreground ring-offset-2 ring-offset-background scale-110"
                                : "opacity-75 hover:opacity-100",
                            )}
                          >
                            {selected && (
                              <Check className="size-3 text-white" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <ResearchTagBadge tag={tag} />
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        {tag.studentCount} {studentNoun} · {tag.usageCount}{" "}
                        {usageNoun}
                      </p>
                    </div>
                    {canManageTags && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`Edit tag ${tag.name}`}
                          onClick={() => startEdit(tag)}
                          className="h-7 px-2"
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`Delete tag ${tag.name}`}
                          onClick={() => {
                            setEditingId(null);
                            setConfirmDeleteId(
                              isConfirmingDelete ? null : tag.id,
                            );
                          }}
                          className="h-7 px-2 text-destructive hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                {isConfirmingDelete && canManageTags && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-destructive/10 px-2.5 py-2 text-xs">
                    <span className="text-destructive">
                      Removes this tag from {tag.studentCount} {studentNoun} and{" "}
                      {tag.usageCount} {usageNoun}.
                    </span>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(null)}
                        className="h-7 text-xs"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={isDeleting}
                        onClick={() => handleDelete(tag.id)}
                        className="h-7 text-xs"
                      >
                        {isDeleting ? "Deleting…" : "Confirm delete"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {canEdit && !canManageTags && (
        <p className="text-xs text-muted-foreground">
          Research scientists can create and assign tags. Contact an admin to
          rename or delete shared tags globally.
        </p>
      )}
    </div>
  );
}

export function ManageTagsDialog({
  tags,
  canEdit,
  canManageTags,
}: {
  tags: ResearchTagFilterOption[];
  canEdit: boolean;
  canManageTags: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();

  if (!canEdit) return null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 text-xs"
        >
          <Settings2 className="size-3.5" />
          Manage tags
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <ManageTagsBody
          tags={tags}
          canEdit={canEdit}
          canManageTags={canManageTags}
          onMutated={() => {
            startTransition(() => {
              router.refresh();
            });
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
