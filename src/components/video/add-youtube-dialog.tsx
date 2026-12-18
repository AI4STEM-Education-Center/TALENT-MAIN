"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import {
  formatTimestamp,
  parseTimestamp,
  parseYouTubeId,
} from "@/lib/video/core";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { readVideoResponse } from "./read-video-response";
import { cn } from "@/lib/utils";

type Preview = {
  youtubeId: string;
  availability: "AVAILABLE" | "EMBED_BLOCKED" | "REMOVED" | "UNKNOWN";
  title: string | null;
  channelTitle: string | null;
  lookupNote: string | null;
  knownDurationMs: number | null;
  pilotEvidenceAvailable: boolean;
  existing: { id: string; title: string | null } | null;
};

const COVERAGE = [
  {
    value: "LINK_ONLY",
    label: "Link only",
    detail: "Mark clips by hand. Nothing is downloaded or analyzed.",
  },
  {
    value: "TRANSCRIPT",
    label: "Transcript",
    detail: "Captions or local speech recognition make the words searchable.",
  },
  {
    value: "AUDIOVISUAL",
    label: "Speech + visuals",
    detail:
      "Also describes frames, formulas and demonstrations on the local model host.",
  },
] as const;

function VideoPreview({ preview }: { preview: Preview }) {
  return (
    <div className="flex gap-3 rounded-[var(--radius)] border p-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element -- YouTube thumbnail */}
      <img
        src={`https://i.ytimg.com/vi/${preview.youtubeId}/mqdefault.jpg`}
        alt=""
        className="h-16 w-28 shrink-0 rounded-sm bg-muted object-cover"
        referrerPolicy="no-referrer"
      />
      <div className="min-w-0 text-sm">
        <p className="truncate font-medium">
          {preview.title ?? "Title unavailable"}
        </p>
        <p className="text-xs text-muted-foreground">
          {preview.channelTitle ?? "Uploader unavailable"}
        </p>
        <p
          className={cn(
            "mt-1 flex items-center gap-1 text-xs",
            preview.availability === "AVAILABLE"
              ? "text-green-700 dark:text-green-400"
              : "text-yellow-800 dark:text-yellow-300",
          )}
        >
          {preview.availability === "AVAILABLE" ? (
            <>
              <CheckCircle2 className="size-3.5" /> Embeddable
            </>
          ) : (
            <>
              <AlertTriangle className="size-3.5" />
              {preview.availability === "EMBED_BLOCKED"
                ? "The owner disabled embedding"
                : preview.availability === "REMOVED"
                  ? "Private or removed"
                  : `Couldn't confirm availability (${preview.lookupNote ?? "offline"})`}
            </>
          )}
        </p>
        {preview.existing && (
          <p className="text-xs text-destructive">
            Already in this class as “{preview.existing.title}”.
          </p>
        )}
        {preview.pilotEvidenceAvailable && (
          <p className="text-xs text-muted-foreground">
            Pilot evidence exists for this video: analysis will replay it.
          </p>
        )}
      </div>
    </div>
  );
}

function CoverageOptions({
  coverage,
  setCoverage,
}: {
  coverage: string;
  setCoverage: (value: string) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">Search coverage</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {COVERAGE.map((c) => (
          <label
            key={c.value}
            className={cn(
              "cursor-pointer rounded-[var(--radius)] border p-2.5 text-sm",
              coverage === c.value
                ? "border-foreground bg-accent/50"
                : "hover:bg-accent/30",
            )}
          >
            <input
              type="radio"
              name="coverage"
              value={c.value}
              checked={coverage === c.value}
              onChange={() => setCoverage(c.value)}
              className="sr-only"
            />
            <span className="block font-medium">{c.label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {c.detail}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function canAddLesson(
  preview: Preview | null,
  title: string,
  durationMs: number | null,
  share: boolean,
  permitted: boolean,
) {
  return (
    !!preview &&
    !preview.existing &&
    preview.availability !== "REMOVED" &&
    preview.availability !== "EMBED_BLOCKED" &&
    !!title.trim() &&
    !!durationMs &&
    share &&
    permitted
  );
}

export function AddYouTubeDialog({
  classId,
  topics,
  trigger,
  onCreated,
}: {
  classId: string;
  topics: { id: string; name: string }[];
  trigger: React.ReactNode;
  onCreated: (materialId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [title, setTitle] = useState("");
  const [duration, setDuration] = useState("");
  const [topicId, setTopicId] = useState("");
  const [coverage, setCoverage] = useState<string>("LINK_ONLY");
  const [rights, setRights] = useState(false);
  const [share, setShare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const id = parseYouTubeId(url);
  useEffect(() => {
    if (!id) return;
    const ctrl = new AbortController();
    const t = window.setTimeout(async () => {
      setChecking(true);
      setPreviewError(null);
      try {
        const res = await fetch(
          `/api/classes/${classId}/materials/youtube/preview?url=${encodeURIComponent(url)}`,
          { signal: ctrl.signal },
        );
        const data = await readVideoResponse<Preview>(
          res,
          "Couldn't check that link.",
        );
        if (ctrl.signal.aborted) return;
        setPreview(data);
        setTitle((t) => t || data.title || "");
        if (data.knownDurationMs)
          setDuration(formatTimestamp(data.knownDurationMs));
        if (data.pilotEvidenceAvailable) setCoverage("AUDIOVISUAL");
      } catch (e) {
        if (!ctrl.signal.aborted)
          setPreviewError(
            e instanceof Error ? e.message : "Couldn't check that link.",
          );
      } finally {
        if (!ctrl.signal.aborted) setChecking(false);
      }
    }, 350);
    return () => {
      ctrl.abort();
      window.clearTimeout(t);
    };
  }, [id, url, classId]);

  const reset = () => {
    setUrl("");
    setChecking(false);
    setTopicId("");
    setPreview(null);
    setPreviewError(null);
    setTitle("");
    setDuration("");
    setCoverage("LINK_ONLY");
    setRights(false);
    setShare(false);
    setError(null);
  };

  const durationMs = parseTimestamp(duration);
  const analyze = coverage !== "LINK_ONLY";
  const canSave = canAddLesson(
    preview,
    title,
    durationMs,
    share,
    !analyze || rights,
  );

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/classes/${classId}/materials/youtube`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          title,
          durationMs,
          topicId: topicId || null,
          processingPermission: coverage,
          analyze,
          rightsConfirmed: rights,
          shareConfirmed: share,
        }),
      });
      const data = await readVideoResponse<{ materialId: string }>(
        res,
        "Couldn't add the lesson.",
      );
      setOpen(false);
      reset();
      onCreated(data.materialId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't add the lesson.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger asChild>
        <button type="button" className="shrink-0">
          {trigger}
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto">
        <DialogTitle>Add a YouTube lesson</DialogTitle>
        <DialogDescription>
          The video stays on YouTube. TALENT stores the link, your clips and
          notes, and who can see them.
        </DialogDescription>
        <form
          className="space-y-4"
          action={async () => {
            if (canSave && !saving) await submit();
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor="yt-url" className="text-sm font-medium">
              YouTube link
            </label>
            <input
              id="yt-url"
              value={url}
              onChange={(e) => {
                if (parseYouTubeId(e.target.value) !== id) reset();
                setUrl(e.target.value);
              }}
              placeholder="https://www.youtube.com/watch?v=…"
              className="h-10 w-full rounded-[var(--radius)] border border-input bg-background px-3 text-sm"
            />
            {url && !id && (
              <p className="text-xs text-destructive">
                Paste a link to one video. Playlists and live streams
                aren&apos;t supported yet.
              </p>
            )}
            {previewError && (
              <p className="text-xs text-destructive">{previewError}</p>
            )}
          </div>

          {checking && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Checking the video…
            </p>
          )}

          {preview && <VideoPreview preview={preview} />}

          <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
            <div className="space-y-1.5">
              <label htmlFor="yt-title" className="text-sm font-medium">
                Title or learning objective
              </label>
              <input
                id="yt-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="h-10 w-full rounded-[var(--radius)] border border-input bg-background px-3 text-sm"
                maxLength={200}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="yt-dur" className="text-sm font-medium">
                Length
              </label>
              <input
                id="yt-dur"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                placeholder="m:ss"
                readOnly={!!preview?.knownDurationMs}
                className="h-10 w-full rounded-[var(--radius)] border border-input bg-background px-3 text-sm tabular-nums read-only:bg-muted"
              />
            </div>
          </div>

          {topics.length > 0 && (
            <div className="space-y-1.5">
              <label htmlFor="yt-topic" className="text-sm font-medium">
                Material topic
              </label>
              <select
                id="yt-topic"
                value={topicId}
                onChange={(e) => setTopicId(e.target.value)}
                className="h-10 w-full rounded-[var(--radius)] border border-input bg-background px-2 text-sm"
              >
                <option value="">None</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <CoverageOptions coverage={coverage} setCoverage={setCoverage} />

          <div className="space-y-2 text-sm">
            {analyze && (
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={rights}
                  onChange={(e) => setRights(e.target.checked)}
                  className="mt-1"
                />
                <span>
                  I have the right to transcribe and analyze this video (for
                  example, it&apos;s my own upload or the owner provided an
                  authorized copy). A public link alone isn&apos;t permission.
                </span>
              </label>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={share}
                onChange={(e) => setShare(e.target.checked)}
                className="mt-1"
              />
              <span>
                The whole upload is appropriate for this class. Students can
                open the full video on YouTube, not just my clips.
              </span>
            </label>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canSave || saving}>
              {saving && <Loader2 className="animate-spin" />}
              {analyze ? "Add and analyze" : "Add lesson"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
