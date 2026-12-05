"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, X } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SessionReplayPlayer } from "@/components/admin/session-replay-player";
import { LocalTime } from "@/components/ui/local-time";
import { sanitizeReplayEntryPath } from "@/lib/student-timeline";

type RecordingMeta = {
  id: string;
  startedAt: string;
  entryPath: string;
  deviceType: string;
  viewportWidth: number;
  viewportHeight: number;
  chunks: Array<{ seq: number }>;
};

export function ReplayModal({
  recordingId,
  targetTimestampMs,
  onClose,
}: {
  recordingId: string;
  targetTimestampMs?: number | null;
  onClose: () => void;
}) {
  const [meta, setMeta] = useState<RecordingMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [maxStageHeight, setMaxStageHeight] = useState(520);

  useEffect(() => {
    const compute = () =>
      setMaxStageHeight(
        Math.min(520, Math.max(240, Math.round(window.innerHeight * 0.55))),
      );
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setMeta(null);

    (async () => {
      try {
        const res = await fetch(
          `/api/admin/session-recordings/${recordingId}`,
          {
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (res.status === 404) {
          if (!controller.signal.aborted) {
            setError(
              "This recording is no longer available (it may have expired or been deleted).",
            );
          }
          return;
        }
        if (!res.ok) {
          throw new Error("Could not load recording metadata.");
        }
        const body = (await res.json()) as RecordingMeta;
        if (!controller.signal.aborted) setMeta(body);
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : "Could not load recording metadata.",
          );
        }
      } finally {
        // react-doctor-disable-next-line react-doctor/no-loading-flag-reset-outside-finally -- aborted request must not clear successor loading state
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [recordingId]);

  const chunkSeqs = useMemo(
    () => (meta ? meta.chunks.map((c) => c.seq) : []),
    [meta],
  );
  const viewport = useMemo(
    () => ({
      width: meta?.viewportWidth || 1280,
      height: meta?.viewportHeight || 720,
    }),
    [meta?.viewportWidth, meta?.viewportHeight],
  );

  const fullPageHref = targetTimestampMs
    ? `/admin/session-replays/${recordingId}?t=${Math.round(targetTimestampMs)}`
    : `/admin/session-replays/${recordingId}`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="w-[calc(100%-2rem)] max-w-[min(96vw,1600px)] sm:max-w-[min(96vw,1600px)] max-h-[92vh] overflow-y-auto p-4 gap-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
          <div className="min-w-0">
            <DialogTitle className="text-base font-semibold">
              Session replay
              {targetTimestampMs ? " (jumped to event ≈)" : ""}
            </DialogTitle>
            {meta && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                <LocalTime value={meta.startedAt} /> ·{" "}
                <span className="capitalize">{meta.deviceType}</span> ·{" "}
                {meta.viewportWidth}×{meta.viewportHeight} · began on{" "}
                <span className="font-mono">
                  {sanitizeReplayEntryPath(meta.entryPath)}
                </span>
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" asChild>
              <Link href={fullPageHref}>
                Open full page <ExternalLink className="size-3.5" />
              </Link>
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label="Close replay"
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        {loading && (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Loading recording…
          </div>
        )}

        {error && (
          <p role="alert" className="py-4 text-sm text-destructive">
            {error}
          </p>
        )}

        {!loading && !error && meta && chunkSeqs.length === 0 && (
          <p className="py-4 text-sm text-muted-foreground">
            This recording has no stored events.
          </p>
        )}

        {!loading && !error && meta && chunkSeqs.length > 0 && (
          <SessionReplayPlayer
            recordingId={meta.id}
            chunkSeqs={chunkSeqs}
            viewport={viewport}
            initialTimestampMs={targetTimestampMs ?? null}
            maxStageHeight={maxStageHeight}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
