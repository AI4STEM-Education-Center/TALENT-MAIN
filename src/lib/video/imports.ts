import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { extractOnScreenText, parseJsonArray } from "./core";
import { sha256Hex } from "./signing";
import { reindexRevision } from "./fts";

/**
 * Durable import protocol. The database row is the truth; the Honker job and
 * the processor's lease are just ways of moving it forward.
 *
 *   QUEUED ──claim──▶ LEASED ──finish(ok)──▶ SUCCEEDED   (revision → REVIEW)
 *     ▲                 │  └──finish(fail)─▶ QUEUED (backoff) | FAILED
 *     └──lease expired──┘  cancel ─────────▶ CANCELLED
 *
 * Results are accepted only with the current lease token, for a revision that
 * still exists and is PROCESSING, and each numbered batch is idempotent: a
 * retry with the same checksum is a no-op, a different checksum is rejected.
 */

export const PIPELINE_VERSION = "pilot-2026-12-18";
export const LEASE_MS = 120_000;
export const MAX_BATCH_ITEMS = 100;
export const PILOT_VIDEO_IDS = ["hTz_rGP4v9Y", "iaauRiRX4do", "0efXaBr_JcU"];

export class JobError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

function newLeaseToken() {
  return randomBytes(24).toString("base64url");
}

/** Claim the oldest runnable import for this worker. */
export async function claimImport(input: { worker: string; modes: string[] }) {
  const now = new Date();
  for (let tries = 0; tries < 3; tries++) {
    const job = await prisma.videoImport.findFirst({
      where: {
        status: "QUEUED",
        cancelRequested: false,
        mode: { in: input.modes },
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }],
        revision: { status: "PROCESSING" },
      },
      orderBy: { createdAt: "asc" },
      include: {
        revision: {
          select: {
            id: true,
            youtubeId: true,
            durationMs: true,
            source: { select: { processingPermission: true } },
          },
        },
      },
    });
    if (!job) return null;
    const leaseToken = newLeaseToken();
    const claimed = await prisma.videoImport.updateMany({
      where: { id: job.id, status: "QUEUED", updatedAt: job.updatedAt },
      data: {
        status: "LEASED",
        leaseOwner: input.worker.slice(0, 80),
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        attempts: { increment: 1 },
        stage: "VALIDATE",
      },
    });
    if (claimed.count !== 1) continue; // lost the race; try the next one
    return {
      importId: job.id,
      leaseToken,
      leaseMs: LEASE_MS,
      revisionId: job.revisionId,
      youtubeId: job.revision.youtubeId,
      durationMs: job.revision.durationMs,
      mode: job.mode,
      pipelineVersion: job.pipelineVersion,
      processingPermission: job.revision.source.processingPermission,
      checkpoint: JSON.parse(job.checkpoint || "{}"),
      attempt: job.attempts + 1,
    };
  }
  return null;
}

async function leasedJob(importId: string, leaseToken: string) {
  const job = await prisma.videoImport.findUnique({
    where: { id: importId },
    include: {
      revision: { select: { id: true, status: true, durationMs: true } },
    },
  });
  if (!job || !job.leaseToken || job.leaseToken !== leaseToken)
    throw new JobError("lease not held", 409);
  if (job.status !== "LEASED") throw new JobError(`job is ${job.status}`, 409);
  if (!job.leaseExpiresAt || job.leaseExpiresAt < new Date())
    throw new JobError("lease expired", 409);
  if (job.revision.status !== "PROCESSING")
    throw new JobError("revision no longer accepts results", 410);
  return job;
}

export const STAGES = [
  "VALIDATE",
  "TRANSCRIBE",
  "DESCRIBE",
  "INDEX",
  "REVIEW",
] as const;

export async function heartbeat(input: {
  importId: string;
  leaseToken: string;
  stage?: string;
  processedMs?: number;
  warning?: string;
}) {
  const job = await leasedJob(input.importId, input.leaseToken);
  const warnings = parseJsonArray(job.warnings);
  if (input.warning) warnings.push(String(input.warning).slice(0, 200));
  await prisma.videoImport.update({
    where: { id: job.id },
    data: {
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      stage: (STAGES as readonly string[]).includes(input.stage ?? "")
        ? input.stage
        : job.stage,
      processedMs: Math.max(
        0,
        Math.min(job.totalMs, Math.floor(input.processedMs ?? job.processedMs)),
      ),
      warnings: JSON.stringify(warnings.slice(-20)),
    },
  });
  return { cancel: job.cancelRequested, leaseMs: LEASE_MS };
}

type CueItem = {
  ordinal: number;
  startMs: number;
  endMs: number;
  transcript?: string;
  transcriptOrigin?: string;
  frameSeconds?: number[];
  visualNotes?: string;
  description?: string;
  concepts?: string[];
};
type SegmentItem = {
  ordinal: number;
  startMs: number;
  endMs: number;
  body: string;
};

const ORIGINS = ["CAPTIONS", "AUTO_CAPTIONS", "ASR", "TEACHER", "NONE"];

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

function checkRange(
  o: { ordinal: unknown; startMs: unknown; endMs: unknown },
  durationMs: number,
) {
  if (
    !Number.isInteger(o.ordinal) ||
    (o.ordinal as number) < 0 ||
    (o.ordinal as number) > 10_000 ||
    !Number.isInteger(o.startMs) ||
    !Number.isInteger(o.endMs) ||
    (o.startMs as number) < 0 ||
    (o.endMs as number) <= (o.startMs as number) ||
    (o.endMs as number) > durationMs + 500
  )
    throw new JobError("item out of range");
}

export async function submitBatch(input: {
  importId: string;
  leaseToken: string;
  batchNo: number;
  kind: "cues" | "segments";
  items: unknown[];
  checksum: string;
}) {
  const job = await leasedJob(input.importId, input.leaseToken);
  if (
    !Number.isInteger(input.batchNo) ||
    input.batchNo < 0 ||
    input.batchNo > 10_000
  )
    throw new JobError("bad batch number");
  if (
    !Array.isArray(input.items) ||
    input.items.length === 0 ||
    input.items.length > MAX_BATCH_ITEMS
  )
    throw new JobError(`batches hold 1–${MAX_BATCH_ITEMS} items`);
  const checksum = sha256Hex(JSON.stringify(input.items));
  if (checksum !== input.checksum) throw new JobError("checksum mismatch");
  const checkpoint = JSON.parse(job.checkpoint || "{}") as {
    batches?: Record<string, string>;
  };
  const batches = checkpoint.batches ?? {};
  const key = `${input.kind}:${input.batchNo}`;
  if (batches[key]) {
    if (batches[key] === checksum) return { duplicate: true, accepted: 0 };
    throw new JobError("batch already accepted with different content", 409);
  }
  const durationMs = job.revision.durationMs;
  if (input.kind === "cues") {
    const items = input.items.map((raw) => {
      const o = raw as CueItem;
      checkRange(o, durationMs);
      const visual = str(o.visualNotes, 6000);
      return {
        revisionId: job.revisionId,
        ordinal: o.ordinal,
        startMs: o.startMs,
        endMs: Math.min(o.endMs, durationMs),
        transcript: str(o.transcript, 6000),
        transcriptOrigin: ORIGINS.includes(o.transcriptOrigin ?? "")
          ? (o.transcriptOrigin as string)
          : "NONE",
        frameSeconds: JSON.stringify(
          (Array.isArray(o.frameSeconds) ? o.frameSeconds : [])
            .filter(
              (x) =>
                typeof x === "number" && x >= 0 && x * 1000 <= durationMs + 500,
            )
            .slice(0, 120),
        ),
        visualNotes: visual,
        onScreenText: JSON.stringify(extractOnScreenText(visual)),
        description: str(o.description, 6000),
        concepts: JSON.stringify(
          (Array.isArray(o.concepts) ? o.concepts : [])
            .filter((c) => typeof c === "string")
            .map((c) => (c as string).slice(0, 80))
            .slice(0, 8),
        ),
      };
    });
    await prisma.$transaction(
      items.map((data) =>
        prisma.videoCue.upsert({
          where: {
            revisionId_ordinal: {
              revisionId: data.revisionId,
              ordinal: data.ordinal,
            },
          },
          create: data,
          update: data,
        }),
      ),
    );
  } else {
    const items = input.items.map((raw) => {
      const o = raw as SegmentItem;
      checkRange(o, durationMs);
      const body = str(o.body, 8000);
      if (!body.trim()) throw new JobError("empty segment body");
      return {
        revisionId: job.revisionId,
        ordinal: o.ordinal,
        startMs: o.startMs,
        endMs: Math.min(o.endMs, durationMs),
        body,
      };
    });
    await prisma.$transaction(
      items.map((data) =>
        prisma.videoSegment.upsert({
          where: {
            revisionId_ordinal: {
              revisionId: data.revisionId,
              ordinal: data.ordinal,
            },
          },
          create: data,
          update: data,
        }),
      ),
    );
  }
  batches[key] = checksum;
  await prisma.videoImport.update({
    where: { id: job.id },
    data: {
      checkpoint: JSON.stringify({ ...checkpoint, batches }),
      leaseExpiresAt: new Date(Date.now() + LEASE_MS),
    },
  });
  return { duplicate: false, accepted: input.items.length };
}

const COVERAGES = ["TRANSCRIPT", "AUDIOVISUAL"];

export async function finishImport(input: {
  importId: string;
  leaseToken: string;
  status: "SUCCEEDED" | "FAILED" | "CANCELLED";
  coverage?: string;
  error?: string;
  provenance?: Record<string, unknown>;
  fingerprint?: string;
  retryable?: boolean;
}) {
  const job = await leasedJob(input.importId, input.leaseToken);
  if (input.status === "CANCELLED") {
    await settleCancelled(job.id, job.revisionId);
    return { status: "CANCELLED" };
  }
  if (input.status === "FAILED") {
    const retry = input.retryable !== false && job.attempts < job.maxAttempts;
    const backoffMs = Math.min(15 * 60_000, 30_000 * 2 ** (job.attempts - 1));
    await prisma.$transaction([
      prisma.videoImport.update({
        where: { id: job.id },
        data: {
          status: retry ? "QUEUED" : "FAILED",
          leaseToken: null,
          leaseOwner: null,
          leaseExpiresAt: retry ? new Date(Date.now() + backoffMs) : null,
          errorMessage: str(input.error, 300) || "Processing failed",
          finishedAt: retry ? null : new Date(),
        },
      }),
      ...(retry
        ? []
        : [
            prisma.videoRevision.update({
              where: { id: job.revisionId },
              data: { status: "FAILED" },
            }),
          ]),
    ]);
    return {
      status: retry ? "QUEUED" : "FAILED",
      retryInMs: retry ? backoffMs : null,
    };
  }
  const [cues, segments] = await Promise.all([
    prisma.videoCue.count({ where: { revisionId: job.revisionId } }),
    prisma.videoSegment.count({ where: { revisionId: job.revisionId } }),
  ]);
  if (cues === 0 || segments === 0)
    throw new JobError("cannot finish without cues and segments", 422);
  const coverage = COVERAGES.includes(input.coverage ?? "")
    ? (input.coverage as string)
    : "TRANSCRIPT";
  await prisma.$transaction(async (tx) => {
    const revision = await tx.videoRevision.update({
      where: { id: job.revisionId },
      data: {
        status: "REVIEW",
        coverage,
        pipelineVersion: job.pipelineVersion,
        fingerprint: str(input.fingerprint, 120) || null,
        provenance: JSON.stringify(input.provenance ?? {}).slice(0, 4000),
        indexVersion: { increment: 1 },
      },
      select: { id: true, sourceId: true, number: true, youtubeId: true },
    });
    await tx.videoImport.update({
      where: { id: job.id },
      data: {
        status: "SUCCEEDED",
        stage: "REVIEW",
        processedMs: job.totalMs,
        leaseToken: null,
        leaseExpiresAt: null,
        finishedAt: new Date(),
        errorMessage: null,
      },
    });
    // Carry staff work forward from the previous working revision of the
    // same YouTube edit, so analysis never discards a teacher's clips/notes.
    const previous = await tx.videoRevision.findFirst({
      where: {
        sourceId: revision.sourceId,
        number: { lt: revision.number },
        youtubeId: revision.youtubeId,
        status: { in: ["REVIEW", "PUBLISHED"] },
      },
      orderBy: { number: "desc" },
      select: { id: true },
    });
    if (previous) {
      const [clips, notes] = await Promise.all([
        tx.videoClip.findMany({ where: { revisionId: previous.id } }),
        tx.videoAnnotation.findMany({
          where: { revisionId: previous.id, cueId: null },
        }),
      ]);
      for (const { id: _id, createdAt: _c, updatedAt: _u, ...c } of clips) {
        void _id;
        void _c;
        void _u;
        await tx.videoClip.create({ data: { ...c, revisionId: revision.id } });
      }
      for (const { id: _id, createdAt: _c, updatedAt: _u, ...a } of notes) {
        void _id;
        void _c;
        void _u;
        await tx.videoAnnotation.create({
          data: { ...a, revisionId: revision.id },
        });
      }
    }
  });
  await reindexRevision(job.revisionId);
  return { status: "SUCCEEDED" };
}

async function settleCancelled(importId: string, revisionId: string) {
  await prisma.$transaction([
    prisma.videoImport.update({
      where: { id: importId },
      data: {
        status: "CANCELLED",
        leaseToken: null,
        leaseExpiresAt: null,
        finishedAt: new Date(),
      },
    }),
    prisma.videoRevision.update({
      where: { id: revisionId },
      data: { status: "FAILED" },
    }),
  ]);
}

/** Staff: request cancellation (immediate when nobody holds the lease). */
export async function requestCancel(importId: string) {
  const job = await prisma.videoImport.findUnique({ where: { id: importId } });
  if (!job) throw new JobError("not found", 404);
  if (job.status === "QUEUED") return settleCancelled(job.id, job.revisionId);
  if (job.status === "LEASED")
    await prisma.videoImport.update({
      where: { id: job.id },
      data: { cancelRequested: true },
    });
}

/** Staff: retry a failed or cancelled import on the same revision. */
export async function retryImport(importId: string) {
  const job = await prisma.videoImport.findUnique({ where: { id: importId } });
  if (!job) throw new JobError("not found", 404);
  if (job.status !== "FAILED" && job.status !== "CANCELLED")
    throw new JobError(
      "Only a failed or cancelled analysis can be retried.",
      409,
    );
  await prisma.$transaction([
    prisma.videoRevision.update({
      where: { id: job.revisionId },
      data: { status: "PROCESSING" },
    }),
    prisma.videoImport.update({
      where: { id: job.id },
      data: {
        status: "QUEUED",
        attempts: 0,
        cancelRequested: false,
        errorMessage: null,
        leaseExpiresAt: null,
        finishedAt: null,
        stage: "VALIDATE",
      },
    }),
  ]);
}

/**
 * Periodic reconciliation (worker): expired leases go back to the queue, or
 * fail once attempts are exhausted. Returns how many rows changed.
 */
export async function reconcileImports(now = new Date()): Promise<number> {
  const stranded = await prisma.videoImport.findMany({
    where: { status: "LEASED", leaseExpiresAt: { lt: now } },
    select: {
      id: true,
      attempts: true,
      maxAttempts: true,
      revisionId: true,
      cancelRequested: true,
    },
  });
  for (const job of stranded) {
    if (job.cancelRequested) {
      await settleCancelled(job.id, job.revisionId);
    } else if (job.attempts >= job.maxAttempts) {
      await prisma.$transaction([
        prisma.videoImport.update({
          where: { id: job.id },
          data: {
            status: "FAILED",
            leaseToken: null,
            errorMessage: "The processor stopped responding.",
            finishedAt: now,
          },
        }),
        prisma.videoRevision.update({
          where: { id: job.revisionId },
          data: { status: "FAILED" },
        }),
      ]);
    } else {
      await prisma.videoImport.update({
        where: { id: job.id },
        data: {
          status: "QUEUED",
          leaseToken: null,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
    }
  }
  return stranded.length;
}

/**
 * Create a YouTube material for a class in one transaction: the material, its
 * class grant, the source, a manual revision teachers can clip immediately,
 * and (optionally) a PROCESSING revision with its queued import.
 */
export async function createYouTubeMaterial(input: {
  ownerTeacherId: string;
  classId: string;
  requestedByUserId: string;
  youtubeId: string;
  title: string;
  durationMs: number;
  channelTitle?: string | null;
  attribution?: string | null;
  license?: string | null;
  topicId?: string | null;
  processingPermission: "LINK_ONLY" | "TRANSCRIPT" | "AUDIOVISUAL";
  analyze: boolean;
  importMode?: "PILOT_REPLAY" | "LOCAL_MEDIA";
}) {
  return prisma.$transaction(async (tx) => {
    const material = await tx.learningMaterial.create({
      data: {
        sourceType: "YOUTUBE",
        teacherId: input.ownerTeacherId,
        classId: input.classId,
        topicId: input.topicId ?? null,
        title: input.title.slice(0, 200),
        originalName: `youtube:${input.youtubeId}`,
        mimeType: "video/youtube",
        sizeBytes: 0,
        storageKey: "",
        bucket: "",
        uploadStatus: "READY",
        processingStatus: input.analyze ? "PROCESSING" : "COMPLETED",
        classLinks: { create: { classId: input.classId } },
      },
    });
    const source = await tx.videoSource.create({
      data: {
        materialId: material.id,
        youtubeId: input.youtubeId,
        channelTitle: input.channelTitle?.slice(0, 200) ?? null,
        attribution: input.attribution?.slice(0, 400) ?? null,
        license: input.license?.slice(0, 120) ?? null,
        durationMs: input.durationMs,
        processingPermission: input.processingPermission,
        availability: "AVAILABLE",
        availabilityCheckedAt: new Date(),
      },
    });
    await tx.videoRevision.create({
      data: {
        sourceId: source.id,
        number: 1,
        youtubeId: input.youtubeId,
        durationMs: input.durationMs,
        coverage: "MANUAL",
        status: "REVIEW",
      },
    });
    let importId: string | null = null;
    if (input.analyze) {
      const rev = await tx.videoRevision.create({
        data: {
          sourceId: source.id,
          number: 2,
          youtubeId: input.youtubeId,
          durationMs: input.durationMs,
          coverage: "MANUAL",
          status: "PROCESSING",
        },
      });
      const job = await tx.videoImport.create({
        data: {
          revisionId: rev.id,
          pipelineVersion: PIPELINE_VERSION,
          mode: input.importMode ?? "PILOT_REPLAY",
          totalMs: input.durationMs,
          requestedById: input.requestedByUserId,
        },
      });
      importId = job.id;
    }
    return { materialId: material.id, sourceId: source.id, importId };
  });
}
