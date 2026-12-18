"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, Minus, Play, Plus, Trash2 } from "lucide-react";
import { formatTimestamp, parseTimestamp } from "@/lib/video/core";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { Range } from "./lesson-timeline";

export type PanelClip = {
  id: string;
  classId: string | null;
  title: string;
  explanation: string;
  startMs: number;
  endMs: number;
  concept: string | null;
  status: string;
  origin: string;
};

export type ClipDraft = {
  clipId: string | null;
  title: string;
  explanation: string;
  concept: string;
  approved: boolean;
  shared: boolean;
};

function TimeField({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: number;
  onChange: (ms: number) => void;
  min: number;
  max: number;
}) {
  const [text, setText] = useState(() => formatTimestamp(value));
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setText(formatTimestamp(value));
  }
  const commit = () => {
    const ms = parseTimestamp(text);
    if (ms === null) setText(formatTimestamp(value));
    else onChange(Math.max(min, Math.min(max, ms)));
  };
  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-8"
        aria-label={`${label} one second earlier`}
        onClick={() => onChange(Math.max(min, value - 1000))}
      >
        <Minus />
      </Button>
      <label className="sr-only" htmlFor={`tf-${label}`}>
        {label}
      </label>
      <input
        id={`tf-${label}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
        className="h-8 w-16 rounded-[var(--radius)] border border-input bg-background text-center text-sm tabular-nums"
        inputMode="numeric"
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-8"
        aria-label={`${label} one second later`}
        onClick={() => onChange(Math.min(max, value + 1000))}
      >
        <Plus />
      </Button>
    </div>
  );
}

export function ClipPanel({
  selection,
  durationMs,
  draft,
  clips,
  saving,
  error,
  onSelection,
  onDraft,
  onSave,
  onPreview,
  onEdit,
  onDelete,
}: {
  selection: Range | null;
  durationMs: number;
  draft: ClipDraft;
  clips: PanelClip[];
  saving: boolean;
  error: string | null;
  onSelection: (r: Range | null) => void;
  onDraft: (d: ClipDraft) => void;
  onSave: () => void;
  onPreview: (r: Range) => void;
  onEdit: (c: PanelClip) => void;
  onDelete: (c: PanelClip) => void;
}) {
  return (
    <div className="space-y-4">
      {selection ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <div className="flex flex-wrap items-center gap-3">
            <TimeField
              label="Start"
              value={selection.startMs}
              min={0}
              max={selection.endMs - 1000}
              onChange={(ms) => onSelection({ ...selection, startMs: ms })}
            />
            <span className="text-muted-foreground">to</span>
            <TimeField
              label="End"
              value={selection.endMs}
              min={selection.startMs + 1000}
              max={durationMs}
              onChange={(ms) => onSelection({ ...selection, endMs: ms })}
            />
            <span className="text-xs tabular-nums text-muted-foreground">
              {Math.round((selection.endMs - selection.startMs) / 1000)} s
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onPreview(selection)}
            >
              <Play className="size-3.5" /> Preview
            </Button>
          </div>
          <input
            value={draft.title}
            onChange={(e) => onDraft({ ...draft, title: e.target.value })}
            placeholder="Clip title students will see, e.g. Friction at the feet"
            aria-label="Clip title"
            className="h-10 w-full rounded-[var(--radius)] border border-input bg-background px-3 text-sm"
            maxLength={160}
          />
          <Textarea
            value={draft.explanation}
            onChange={(e) => onDraft({ ...draft, explanation: e.target.value })}
            placeholder="One or two sentences on what to watch for. Shown on the student's card."
            aria-label="Explanation"
            rows={2}
            className="text-sm"
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <input
              value={draft.concept}
              onChange={(e) => onDraft({ ...draft, concept: e.target.value })}
              placeholder="Concept (optional)"
              aria-label="Concept"
              className="h-8 w-40 rounded-[var(--radius)] border border-input bg-background px-2 text-xs"
            />
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draft.approved}
                onChange={(e) =>
                  onDraft({ ...draft, approved: e.target.checked })
                }
              />
              Approved for students
            </label>
            {!draft.clipId && (
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={draft.shared}
                  onChange={(e) =>
                    onDraft({ ...draft, shared: e.target.checked })
                  }
                />
                Every class with this video
              </label>
            )}
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={saving || !draft.title.trim()}
            >
              {saving && <Loader2 className="animate-spin" />}
              {draft.clipId ? "Save changes" : "Save clip"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onSelection(null)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <p className="rounded-[var(--radius)] border border-dashed p-3 text-sm text-muted-foreground">
          Drag across the timeline, press{" "}
          <span className="font-medium text-foreground">Trim</span> on a match,
          or choose
          <span className="font-medium text-foreground">
            {" "}
            Start a clip here
          </span>{" "}
          on a moment to mark a clip.
        </p>
      )}

      <div>
        <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Clips in this lesson ({clips.length})
        </h4>
        {clips.length === 0 ? (
          <p className="text-sm text-muted-foreground">No clips yet.</p>
        ) : (
          <ul className="divide-y rounded-[var(--radius)] border">
            {clips.map((c) => (
              <li key={c.id} className="flex items-start gap-2 p-2.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => onEdit(c)}
                >
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    {c.status === "APPROVED" ? (
                      <CheckCircle2
                        className="size-3.5 shrink-0 text-green-700 dark:text-green-400"
                        aria-label="Approved"
                      />
                    ) : (
                      <span className="rounded-sm border border-dashed px-1 text-[10px] font-normal text-muted-foreground">
                        draft
                      </span>
                    )}
                    <span className="truncate">{c.title}</span>
                  </p>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {formatTimestamp(c.startMs)}–{formatTimestamp(c.endMs)}
                    {c.concept ? ` · ${c.concept}` : ""} ·{" "}
                    {c.classId ? "this class" : "all classes"}
                  </p>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  className={cn("size-8")}
                  aria-label={`Play ${c.title}`}
                  onClick={() => onPreview(c)}
                >
                  <Play />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-8 text-muted-foreground hover:text-destructive"
                  aria-label={`Delete ${c.title}`}
                  onClick={() => onDelete(c)}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
