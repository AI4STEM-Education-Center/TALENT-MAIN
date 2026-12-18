"use client";

import { useRef, useState, useTransition } from "react";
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
} from "@/lib/research-annotations";
import { ResearchTagBadge } from "./ResearchTagBadge";

function TagColorPicker({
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

function CreateSharedTagForm({
  onCreated,
  onError,
}: {
  onCreated: () => void;
  onError: (msg: string | null) => void;
}) {
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState<ResearchTagColor>("blue");
  const [creating, setCreating] = useState(false);
  const submittingRef = useRef(false);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submittingRef.current || creating) return;
    const cleaned = normalizeTagName(newName);
    if (!cleaned) return;
    submittingRef.current = true;
    onError(null);
    setCreating(true);
    try {
      const res = await fetch("/api/admin/research-tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleaned, color: newColor }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        onError(data?.error ?? "Could not create tag.");
        return;
      }
      setNewName("");
      onCreated();
    } catch {
      onError("Could not create tag. Please try again.");
    } finally {
      submittingRef.current = false;
      setCreating(false);
    }
  };

  return (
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
      <TagColorPicker
        value={newColor}
        onChange={setNewColor}
        ariaLabel="New shared tag color"
      />
    </form>
  );
}

function ManageTagRow({
  tag,
  canManageTags,
  onMutated,
  onError,
}: {
  tag: ResearchTagFilterOption;
  canManageTags: boolean;
  onMutated: () => void;
  onError: (msg: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(tag.name);
  const [editColor, setEditColor] = useState<ResearchTagColor>(tag.color);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const studentNoun = tag.studentCount === 1 ? "student" : "students";
  const usageNoun = tag.usageCount === 1 ? "record" : "records";

  const handleSaveEdit = async () => {
    if (saving) return;
    const cleaned = normalizeTagName(editName);
    if (!cleaned) return;
    onError(null);
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/research-tags/${tag.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleaned, color: editColor }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        onError(data?.error ?? "Could not update tag.");
        return;
      }
      setEditing(false);
      onMutated();
    } catch {
      onError("Could not update tag. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleting) return;
    onError(null);
    setDeleting(true);
    try {
      const res = await fetch(`/api/admin/research-tags/${tag.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        onError(data?.error ?? "Could not delete tag.");
        return;
      }
      setConfirmDelete(false);
      onMutated();
    } catch {
      onError("Could not delete tag. Please try again.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border p-2.5 text-sm">
      {editing ? (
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
              disabled={saving || !normalizeTagName(editName)}
              onClick={handleSaveEdit}
              className="h-8 text-xs"
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : "Save"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              onClick={() => setEditing(false)}
              aria-label="Cancel rename"
              className="h-8 px-2"
            >
              <X className="size-3.5" />
            </Button>
          </div>
          <TagColorPicker
            value={editColor}
            onChange={setEditColor}
            ariaLabel={`Color for tag ${tag.name}`}
          />
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <ResearchTagBadge tag={tag} />
            <p className="text-[11px] text-muted-foreground tabular-nums">
              {tag.studentCount} {studentNoun} · {tag.usageCount} {usageNoun}
            </p>
          </div>
          {canManageTags && (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Edit tag ${tag.name}`}
                onClick={() => {
                  onError(null);
                  setConfirmDelete(false);
                  setEditName(tag.name);
                  setEditColor(tag.color);
                  setEditing(true);
                }}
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
                  setEditing(false);
                  setConfirmDelete((v) => !v);
                }}
                className="h-7 px-2 text-destructive hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      )}

      {confirmDelete && canManageTags && (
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
              disabled={deleting}
              onClick={() => setConfirmDelete(false)}
              className="h-7 text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={deleting}
              onClick={handleDelete}
              className="h-7 text-xs"
            >
              {deleting ? "Deleting…" : "Confirm delete"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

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
  const [error, setError] = useState<string | null>(null);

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
        <CreateSharedTagForm onCreated={onMutated} onError={setError} />
      )}

      <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
        {tags.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            No research tags created yet.
          </p>
        ) : (
          tags.map((tag) => (
            <ManageTagRow
              key={tag.id}
              tag={tag}
              canManageTags={canManageTags}
              onMutated={onMutated}
              onError={setError}
            />
          ))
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
