"use client";

import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Eye,
  Loader2,
  RotateCcw,
  Square,
  Wand2,
} from "lucide-react";
import { formatTimestamp } from "@/lib/video/core";
import type { StudioData } from "@/lib/video/studio";
import { Button } from "@/components/ui/button";

const COVERAGE: Record<string, string> = {
  MANUAL: "Manual clips only",
  TRANSCRIPT: "Transcript searchable",
  AUDIOVISUAL: "Speech + visuals searchable",
};

const STAGES = ["VALIDATE", "TRANSCRIBE", "DESCRIBE", "INDEX", "REVIEW"];
const STAGE_LABEL: Record<string, string> = {
  VALIDATE: "Checking source",
  TRANSCRIBE: "Speech",
  DESCRIBE: "Frames",
  INDEX: "Search index",
  REVIEW: "Ready to review",
};

type PublishProps = {
  data: StudioData;
  busy: string | null;
  onPublish: () => void;
  onUnpublish: () => void;
  onStudentView: () => void;
  onImport: (action: "analyze" | "cancel" | "retry") => void;
};

function AnalysisProgress({
  job,
  busy,
  onImport,
}: Pick<PublishProps, "busy" | "onImport"> & {
  job: NonNullable<StudioData["latestImport"]>;
}) {
  const idx = STAGES.indexOf(job.stage);
  return (
    <div className="space-y-2">
      <ol className="flex gap-1" aria-label="Analysis progress">
        {STAGES.map((s, at) => {
          return (
            <li key={s} className="flex-1">
              <span
                className={
                  at < idx
                    ? "block h-1.5 rounded-full bg-primary"
                    : at === idx
                      ? "block h-1.5 animate-pulse rounded-full bg-primary/60"
                      : "block h-1.5 rounded-full bg-muted"
                }
              />
              <span className="mt-1 block text-[10px] text-muted-foreground">
                {STAGE_LABEL[s]}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="text-xs tabular-nums">
        {job.status === "QUEUED"
          ? "Waiting for the local processor"
          : `${formatTimestamp(job.processedMs)} of ${formatTimestamp(job.totalMs)} processed`}
        {job.mode === "PILOT_REPLAY" && " · pilot replay"} · attempt{" "}
        {Math.max(1, job.attempts)}/{job.maxAttempts}
      </p>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => onImport("cancel")}
        disabled={!!busy || job.cancelRequested}
      >
        <Square className="size-3.5" />{" "}
        {job.cancelRequested ? "Cancelling…" : "Cancel"}
      </Button>
    </div>
  );
}

function AnalysisStatus({
  data,
  busy,
  onImport,
}: Pick<PublishProps, "data" | "busy" | "onImport">) {
  const job = data.latestImport;
  const running = job?.status === "QUEUED" || job?.status === "LEASED";
  const failed = job?.status === "FAILED" || job?.status === "CANCELLED";
  return (
    <div className="border-t pt-3">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Analysis
      </p>
      {running ? (
        <AnalysisProgress job={job} busy={busy} onImport={onImport} />
      ) : failed ? (
        <div className="space-y-2">
          <p className="flex items-start gap-1.5 text-xs text-destructive">
            <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
            Revision {job.revisionNumber}{" "}
            {job.status === "CANCELLED"
              ? "was cancelled"
              : `failed: ${job.errorMessage ?? "unknown error"}`}
            . The last published version stays live.
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onImport("retry")}
            disabled={!!busy}
          >
            <RotateCcw className="size-3.5" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {data.source.processingPermission === "LINK_ONLY"
              ? "Link only: no transcription or frame analysis is permitted for this source."
              : "Runs on the local model host, one lesson at a time. The live version stays available while it runs."}
          </p>
          {data.source.processingPermission !== "LINK_ONLY" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onImport("analyze")}
              disabled={!!busy}
            >
              <Wand2 className="size-3.5" /> Analyze again
            </Button>
          )}
        </div>
      )}
      {!!job?.warnings.length && (
        <ul className="mt-2 list-disc pl-4 text-[11px] text-muted-foreground">
          {job.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PublicationStatus({
  data,
  isLivePublished,
}: {
  data: StudioData;
  isLivePublished: boolean;
}) {
  const rev = data.revision;
  const approvedClips = data.clips.filter(
    (c) => c.status === "APPROVED",
  ).length;

  return (
    <div className="flex items-start gap-2.5">
      {isLivePublished ? (
        <CheckCircle2
          className="mt-0.5 size-5 text-green-700 dark:text-green-400"
          aria-hidden
        />
      ) : (
        <CircleDashed
          className="mt-0.5 size-5 text-muted-foreground"
          aria-hidden
        />
      )}
      <div>
        <p className="font-semibold">
          {isLivePublished
            ? `Published · revision ${rev?.number}`
            : data.source.publishedRevisionId
              ? "An earlier revision is live"
              : "Not visible to students"}
        </p>
        <p className="text-xs text-muted-foreground">
          {rev
            ? `${COVERAGE[rev.coverage] ?? rev.coverage} · ${approvedClips} approved clip${approvedClips === 1 ? "" : "s"}`
            : "No reviewable revision yet"}
        </p>
      </div>
    </div>
  );
}

export function PublishPanel({
  data,
  busy,
  onPublish,
  onUnpublish,
  onStudentView,
  onImport,
}: PublishProps) {
  const rev = data.revision;
  const isLivePublished = !!rev && data.source.publishedRevisionId === rev.id;
  return (
    <div className="space-y-4 text-sm">
      <PublicationStatus data={data} isLivePublished={isLivePublished} />

      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Who sees it
        </p>
        <ul className="space-y-0.5">
          {data.material.classes.map((c) => (
            <li key={c.id} className="flex items-center gap-1.5">
              <span className="size-1.5 rounded-full bg-foreground/60" />{" "}
              {c.name}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-muted-foreground">
          Students can still open the whole upload on YouTube; clip bounds are a
          convenience, not a restriction.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {rev && !isLivePublished && (
          <Button size="sm" onClick={onPublish} disabled={!!busy}>
            {busy === "publish" && <Loader2 className="animate-spin" />}
            Publish to{" "}
            {data.material.classes.length === 1
              ? data.material.classes[0].name
              : `${data.material.classes.length} classes`}
          </Button>
        )}
        {isLivePublished && (
          <Button
            size="sm"
            variant="outline"
            onClick={onUnpublish}
            disabled={!!busy}
          >
            {busy === "unpublish" && <Loader2 className="animate-spin" />}{" "}
            Unpublish
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onStudentView}>
          <Eye /> Student view
        </Button>
      </div>

      <AnalysisStatus data={data} busy={busy} onImport={onImport} />

      {rev && (
        <details className="border-t pt-3 text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">
            Provenance · revision {rev.number}
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {Object.entries(rev.provenance).map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="capitalize">{k}</dt>
                <dd className="text-foreground/80">{String(v)}</dd>
              </div>
            ))}
            <dt>History</dt>
            <dd>
              {data.revisions
                .map((r) => `r${r.number} ${r.status.toLowerCase()}`)
                .join(" · ")}
            </dd>
          </dl>
        </details>
      )}
    </div>
  );
}
