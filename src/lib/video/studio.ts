import { prisma } from "@/lib/prisma";
import {
  contextKey,
  parseJsonArray,
  validateClipBounds,
  type ClipBounds,
} from "./core";
import { reindexRevision } from "./fts";
import { stageRevision } from "./staging";

/**
 * Teacher/admin studio: the read model for one video in one class context,
 * and every revision-checked edit. Machine output on VideoCue is never
 * overwritten — corrections, notes, synonyms and exclusions are annotations
 * with an author, a scope (shared or one class) and a visibility.
 */

export class StudioError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export const ANNOTATION_KINDS = [
  "NOTE",
  "CORRECTION",
  "SYNONYM",
  "EXCLUDE",
] as const;
export const CORRECTION_FIELDS = [
  "transcript",
  "visual",
  "description",
] as const;

export async function loadStudio(materialId: string, classId: string) {
  const material = await prisma.learningMaterial.findUnique({
    where: { id: materialId },
    select: {
      id: true,
      title: true,
      originalName: true,
      createdAt: true,
      topic: { select: { id: true, name: true, contentType: true } },
      classLinks: { select: { class: { select: { id: true, name: true } } } },
      video: true,
    },
  });
  if (!material?.video) return null;
  const source = material.video;
  const revisions = await prisma.videoRevision.findMany({
    where: { sourceId: source.id },
    orderBy: { number: "desc" },
    select: {
      id: true,
      number: true,
      status: true,
      coverage: true,
      createdAt: true,
      approvedAt: true,
      editVersion: true,
      indexVersion: true,
      provenance: true,
      pipelineVersion: true,
      durationMs: true,
      importJob: {
        select: {
          id: true,
          status: true,
          stage: true,
          mode: true,
          attempts: true,
          maxAttempts: true,
          processedMs: true,
          totalMs: true,
          warnings: true,
          errorMessage: true,
          updatedAt: true,
          cancelRequested: true,
        },
      },
    },
  });
  const working =
    revisions.find((r) => r.status === "REVIEW" || r.status === "PUBLISHED") ??
    null;
  const latest = revisions[0] ?? null;
  const [cues, annotations, clips, decisions] = working
    ? await Promise.all([
        prisma.videoCue.findMany({
          where: { revisionId: working.id },
          orderBy: { ordinal: "asc" },
        }),
        prisma.videoAnnotation.findMany({
          where: {
            revisionId: working.id,
            OR: [{ classId: null }, { classId }],
          },
          orderBy: { startMs: "asc" },
        }),
        prisma.videoClip.findMany({
          where: {
            revisionId: working.id,
            OR: [{ classId: null }, { classId }],
          },
          orderBy: { startMs: "asc" },
        }),
        prisma.videoSuggestion.findMany({
          where: { revisionId: working.id, classId },
          orderBy: { updatedAt: "desc" },
        }),
      ])
    : [[], [], [], []];
  const authorIds = [...new Set(annotations.map((a) => a.authorUserId))];
  const authors = await prisma.user.findMany({
    where: { id: { in: authorIds } },
    select: { id: true, firstName: true, lastName: true, role: true },
  });
  const authorName = new Map(
    authors.map((a) => [
      a.id,
      `${a.firstName} ${a.lastName}`.trim() +
        (a.role === "ADMIN" ? " (admin)" : ""),
    ]),
  );

  return {
    material: {
      id: material.id,
      title: material.title ?? material.originalName,
      topic:
        material.topic?.contentType === "MATERIAL"
          ? { id: material.topic.id, name: material.topic.name }
          : null,
      classes: material.classLinks.map((l) => l.class),
    },
    source: {
      youtubeId: source.youtubeId,
      channelTitle: source.channelTitle,
      attribution: source.attribution,
      license: source.license,
      durationMs: source.durationMs,
      availability: source.availability,
      processingPermission: source.processingPermission,
      dataOrigin: source.dataOrigin,
      publishedRevisionId: source.publishedRevisionId,
      publishedAt: source.publishedAt?.toISOString() ?? null,
    },
    revision: working
      ? {
          ...working,
          createdAt: working.createdAt.toISOString(),
          approvedAt: working.approvedAt?.toISOString() ?? null,
          provenance: safeJson(working.provenance),
          importJob: undefined,
        }
      : null,
    latestImport: latest?.importJob
      ? {
          ...latest.importJob,
          revisionNumber: latest.number,
          revisionStatus: latest.status,
          warnings: parseJsonArray(latest.importJob.warnings),
          updatedAt: latest.importJob.updatedAt.toISOString(),
        }
      : null,
    revisions: revisions.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      coverage: r.coverage,
      createdAt: r.createdAt.toISOString(),
    })),
    cues: cues.map((c) => ({
      id: c.id,
      ordinal: c.ordinal,
      startMs: c.startMs,
      endMs: c.endMs,
      transcript: c.transcript,
      transcriptOrigin: c.transcriptOrigin,
      frameSeconds: parseJsonArray<number>(c.frameSeconds),
      visualNotes: c.visualNotes,
      onScreenText: parseJsonArray(c.onScreenText),
      description: c.description,
      concepts: parseJsonArray(c.concepts),
      uncertainty: c.uncertainty,
    })),
    annotations: annotations.map((a) => ({
      id: a.id,
      cueId: a.cueId,
      classId: a.classId,
      kind: a.kind,
      field: a.field,
      body: a.body,
      startMs: a.startMs,
      endMs: a.endMs,
      visibility: a.visibility,
      author: authorName.get(a.authorUserId) ?? "Unknown",
      updatedAt: a.updatedAt.toISOString(),
    })),
    clips: clips.map((c) => ({
      id: c.id,
      classId: c.classId,
      title: c.title,
      explanation: c.explanation,
      startMs: c.startMs,
      endMs: c.endMs,
      concept: c.concept,
      status: c.status,
      origin: c.origin,
      evidence: parseJsonArray(c.evidence),
    })),
    decisions: decisions.map((d) => ({
      id: d.id,
      context: d.context,
      startMs: d.startMs,
      endMs: d.endMs,
      decision: d.decision,
      reason: d.reason,
    })),
  };
}

export type StudioData = NonNullable<Awaited<ReturnType<typeof loadStudio>>>;

function safeJson(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** The revision a staff edit targets, checked for status and edit version. */
async function editableRevision(
  materialId: string,
  revisionId: string,
  expectedEditVersion?: number,
) {
  const revision = await prisma.videoRevision.findFirst({
    where: {
      id: revisionId,
      source: { materialId },
      status: { in: ["REVIEW", "PUBLISHED"] },
    },
    select: { id: true, durationMs: true, editVersion: true, status: true },
  });
  if (!revision) throw new StudioError("That revision is not editable.", 404);
  if (
    expectedEditVersion !== undefined &&
    expectedEditVersion !== revision.editVersion
  )
    throw new StudioError(
      "Someone else changed this lesson. Reload to see their edits.",
      409,
    );
  return revision;
}

async function bumpVersions(revisionId: string, reindex: boolean) {
  const r = await prisma.videoRevision.update({
    where: { id: revisionId },
    data: {
      editVersion: { increment: 1 },
      ...(reindex ? { indexVersion: { increment: 1 } } : {}),
    },
    select: { editVersion: true, indexVersion: true },
  });
  if (reindex) await reindexRevision(revisionId);
  return r;
}

/**
 * Rebuild window bodies from cue descriptions with shared description
 * corrections applied (20 s windows = two consecutive ten-second cues).
 * Returns true when any body changed, so vectors need restaging.
 */
export async function rebuildSegmentBodies(
  revisionId: string,
): Promise<boolean> {
  const [cues, corrections, segments] = await Promise.all([
    prisma.videoCue.findMany({
      where: { revisionId },
      orderBy: { ordinal: "asc" },
      select: { id: true, description: true },
    }),
    prisma.videoAnnotation.findMany({
      where: {
        revisionId,
        kind: "CORRECTION",
        field: "description",
        classId: null,
        status: "APPROVED",
        cueId: { not: null },
      },
      orderBy: { updatedAt: "asc" },
      select: { cueId: true, body: true },
    }),
    prisma.videoSegment.findMany({
      where: { revisionId },
      orderBy: { ordinal: "asc" },
      select: { id: true, ordinal: true, body: true },
    }),
  ]);
  const effective = new Map(cues.map((c) => [c.id, c.description]));
  for (const c of corrections) if (c.cueId) effective.set(c.cueId, c.body);
  const texts = cues.map((c) => effective.get(c.id) ?? "");
  let changed = false;
  for (const s of segments) {
    const body =
      texts.length === 1
        ? texts[0]
        : [texts[s.ordinal], texts[s.ordinal + 1]].filter(Boolean).join("\n");
    if (body && body !== s.body) {
      changed = true;
      await prisma.videoSegment.update({ where: { id: s.id }, data: { body } });
    }
  }
  return changed;
}

export async function createAnnotation(input: {
  materialId: string;
  classId: string;
  userId: string;
  revisionId: string;
  expectedEditVersion?: number;
  cueId?: string | null;
  kind: string;
  field?: string | null;
  body: string;
  startMs: number;
  endMs: number;
  visibility?: string;
  shared?: boolean;
}) {
  const revision = await editableRevision(
    input.materialId,
    input.revisionId,
    input.expectedEditVersion,
  );
  if (!(ANNOTATION_KINDS as readonly string[]).includes(input.kind))
    throw new StudioError("Unknown annotation kind.");
  if (
    input.kind === "CORRECTION" &&
    !(CORRECTION_FIELDS as readonly string[]).includes(input.field ?? "")
  )
    throw new StudioError("Choose what the correction replaces.");
  const body = (input.body ?? "").trim().slice(0, 4000);
  if (input.kind !== "EXCLUDE" && !body)
    throw new StudioError("Write the note or correction first.");
  const bounds = validateClipBounds(
    { startMs: input.startMs, endMs: input.endMs },
    revision.durationMs,
  );
  if (!bounds.ok) throw new StudioError(bounds.error);
  if (input.cueId) {
    const cue = await prisma.videoCue.findFirst({
      where: { id: input.cueId, revisionId: revision.id },
      select: { id: true },
    });
    if (!cue)
      throw new StudioError("That moment is not part of this revision.");
  }
  const created = await prisma.videoAnnotation.create({
    data: {
      revisionId: revision.id,
      cueId: input.cueId ?? null,
      classId: input.shared ? null : input.classId,
      authorUserId: input.userId,
      kind: input.kind,
      field: input.kind === "CORRECTION" ? input.field : null,
      body,
      startMs: bounds.value.startMs,
      endMs: bounds.value.endMs,
      visibility: input.visibility === "STUDENT" ? "STUDENT" : "STAFF",
      editVersion: revision.editVersion + 1,
    },
  });
  await afterAnnotationChange(
    revision.id,
    created.kind,
    created.field,
    created.classId,
  );
  return created;
}

export async function deleteAnnotation(input: {
  materialId: string;
  classId: string;
  annotationId: string;
}) {
  const annotation = await prisma.videoAnnotation.findFirst({
    where: {
      id: input.annotationId,
      revision: { source: { materialId: input.materialId } },
      OR: [{ classId: null }, { classId: input.classId }],
    },
  });
  if (!annotation) throw new StudioError("Annotation not found.", 404);
  await prisma.videoAnnotation.delete({ where: { id: annotation.id } });
  await afterAnnotationChange(
    annotation.revisionId,
    annotation.kind,
    annotation.field,
    annotation.classId,
  );
}

async function afterAnnotationChange(
  revisionId: string,
  kind: string,
  field: string | null,
  classId: string | null,
) {
  let restage = false;
  if (kind === "CORRECTION" && field === "description" && classId === null) {
    restage = await rebuildSegmentBodies(revisionId);
  }
  await bumpVersions(revisionId, kind !== "EXCLUDE");
  if (restage) {
    // Corrected text changes the description vectors; media vectors stay.
    // Best effort: search restages on demand if the model host is offline.
    void stageRevision(revisionId).catch(() => undefined);
  }
}

export async function upsertClip(input: {
  materialId: string;
  classId: string;
  userId: string;
  revisionId: string;
  clipId?: string | null;
  title: string;
  explanation?: string;
  startMs: number;
  endMs: number;
  concept?: string | null;
  status?: string;
  origin?: string;
  shared?: boolean;
  evidence?: string[];
}) {
  const revision = await editableRevision(input.materialId, input.revisionId);
  const bounds = validateClipBounds(
    { startMs: input.startMs, endMs: input.endMs },
    revision.durationMs,
  );
  if (!bounds.ok) throw new StudioError(bounds.error);
  const title = (input.title ?? "").trim().slice(0, 160);
  if (!title) throw new StudioError("Give the clip a short title.");
  const evidence = (
    await prisma.videoCue.findMany({
      where: {
        revisionId: revision.id,
        startMs: { lt: bounds.value.endMs },
        endMs: { gt: bounds.value.startMs },
      },
      select: { id: true },
    })
  ).map((c) => c.id);
  const data = {
    title,
    explanation: (input.explanation ?? "").trim().slice(0, 2000),
    startMs: bounds.value.startMs,
    endMs: bounds.value.endMs,
    concept: input.concept?.trim().slice(0, 120) || null,
    status: input.status === "APPROVED" ? "APPROVED" : "DRAFT",
    evidence: JSON.stringify(evidence),
  };
  if (input.clipId) {
    const existing = await prisma.videoClip.findFirst({
      where: {
        id: input.clipId,
        materialId: input.materialId,
        OR: [{ classId: null }, { classId: input.classId }],
      },
    });
    if (!existing) throw new StudioError("Clip not found.", 404);
    const clip = await prisma.videoClip.update({
      where: { id: existing.id },
      data,
    });
    await bumpVersions(revision.id, false);
    return clip;
  }
  const clip = await prisma.videoClip.create({
    data: {
      ...data,
      materialId: input.materialId,
      revisionId: revision.id,
      classId: input.shared ? null : input.classId,
      origin: input.origin === "SEARCH" ? "SEARCH" : "MANUAL",
      createdById: input.userId,
    },
  });
  await bumpVersions(revision.id, false);
  return clip;
}

export async function deleteClip(input: {
  materialId: string;
  classId: string;
  clipId: string;
}) {
  const existing = await prisma.videoClip.findFirst({
    where: {
      id: input.clipId,
      materialId: input.materialId,
      OR: [{ classId: null }, { classId: input.classId }],
    },
  });
  if (!existing) throw new StudioError("Clip not found.", 404);
  await prisma.videoClip.delete({ where: { id: existing.id } });
  await bumpVersions(existing.revisionId, false);
}

/** Pin or dismiss a moment for one class and context; "CLEAR" undoes it. */
export async function decideSuggestion(input: {
  classId: string;
  userId: string;
  revisionId: string;
  allowedRevisionIds: string[];
  context: string;
  startMs: number;
  endMs: number;
  decision: "PINNED" | "DISMISSED" | "CLEAR";
  reason?: string;
  clipId?: string | null;
}) {
  if (!input.allowedRevisionIds.includes(input.revisionId))
    throw new StudioError("That video is not in this class.", 404);
  const context = input.context.trim().slice(0, 200);
  if (!context) throw new StudioError("Say which concept or goal this is for.");
  const revision = await prisma.videoRevision.findUnique({
    where: { id: input.revisionId },
    select: { durationMs: true },
  });
  if (!revision) throw new StudioError("Revision not found.", 404);
  const bounds = validateClipBounds(
    { startMs: input.startMs, endMs: input.endMs },
    revision.durationMs,
  );
  if (!bounds.ok) throw new StudioError(bounds.error);
  const key = contextKey(context);
  const where = {
    classId_contextKey_revisionId_startMs: {
      classId: input.classId,
      contextKey: key,
      revisionId: input.revisionId,
      startMs: bounds.value.startMs,
    },
  };
  if (input.decision === "CLEAR") {
    await prisma.videoSuggestion.deleteMany({
      where: {
        classId: input.classId,
        contextKey: key,
        revisionId: input.revisionId,
        startMs: {
          gt: bounds.value.startMs - 20_000,
          lt: bounds.value.startMs + 20_000,
        },
      },
    });
    return null;
  }
  return prisma.videoSuggestion.upsert({
    where,
    create: {
      classId: input.classId,
      contextKey: key,
      context,
      revisionId: input.revisionId,
      clipId: input.clipId ?? null,
      startMs: bounds.value.startMs,
      endMs: bounds.value.endMs,
      reason: (input.reason ?? "").slice(0, 400),
      decision: input.decision,
      decidedById: input.userId,
    },
    update: {
      decision: input.decision,
      endMs: bounds.value.endMs,
      reason: (input.reason ?? "").slice(0, 400),
      decidedById: input.userId,
      clipId: input.clipId ?? null,
    },
  });
}

/**
 * Publish a reviewed revision: verify the lexical index for it, stage vectors
 * (best effort — search restages on demand), then switch the active pointer
 * in one transaction. The previous published revision is kept as SUPERSEDED
 * for rollback.
 */
export async function publishRevision(input: {
  materialId: string;
  revisionId: string;
  userId: string;
  expectedEditVersion?: number;
}) {
  const revision = await editableRevision(
    input.materialId,
    input.revisionId,
    input.expectedEditVersion,
  );
  const [segmentCount, rows] = await Promise.all([
    prisma.videoSegment.count({ where: { revisionId: revision.id } }),
    reindexRevision(revision.id),
  ]);
  if (segmentCount > 0 && rows === 0)
    throw new StudioError(
      "The search index could not be built. Try again.",
      500,
    );
  const vectorsStaged =
    segmentCount > 0 ? await stageRevision(revision.id) : false;
  await prisma.$transaction(async (tx) => {
    const source = await tx.videoSource.findUniqueOrThrow({
      where: { materialId: input.materialId },
      select: { id: true, publishedRevisionId: true },
    });
    if (
      source.publishedRevisionId &&
      source.publishedRevisionId !== revision.id
    ) {
      await tx.videoRevision.update({
        where: { id: source.publishedRevisionId },
        data: { status: "SUPERSEDED" },
      });
    }
    const updated = await tx.videoRevision.updateMany({
      where: { id: revision.id, editVersion: revision.editVersion },
      data: {
        status: "PUBLISHED",
        approvedById: input.userId,
        approvedAt: new Date(),
      },
    });
    if (updated.count !== 1)
      throw new StudioError(
        "Someone else changed this lesson while you were publishing. Reload and try again.",
        409,
      );
    await tx.videoSource.update({
      where: { id: source.id },
      data: { publishedRevisionId: revision.id, publishedAt: new Date() },
    });
    await tx.learningMaterial.update({
      where: { id: input.materialId },
      data: { uploadStatus: "READY", processingStatus: "COMPLETED" },
    });
  });
  return { vectorsStaged, segmentCount };
}

export async function unpublish(input: { materialId: string }) {
  await prisma.$transaction(async (tx) => {
    const source = await tx.videoSource.findUniqueOrThrow({
      where: { materialId: input.materialId },
      select: { id: true, publishedRevisionId: true },
    });
    if (!source.publishedRevisionId) return;
    await tx.videoRevision.update({
      where: { id: source.publishedRevisionId },
      data: { status: "REVIEW" },
    });
    await tx.videoSource.update({
      where: { id: source.id },
      data: { publishedRevisionId: null, publishedAt: null },
    });
  });
}

export type { ClipBounds };
