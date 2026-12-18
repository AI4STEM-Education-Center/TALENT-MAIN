import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { logSystemEvent } from "@/lib/system-log";
import {
  emptyAnnotationSummary,
  hasNullByte,
  hasTagControlChars,
  MAX_ANNOTATION_ID_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_TAG_NAME_LENGTH,
  MAX_TAGS_PER_ANNOTATION,
  normalizeDescription,
  normalizeDescriptionSearch,
  normalizeTagColor,
  normalizeTagKey,
  normalizeTagName,
  type ResearchAnnotationSummary,
  type ResearchAnnotationTargetType,
  type ResearchTagColor,
  type ResearchTagFilterOption,
  type ResearchTagSummary,
  type ResearchUsageKind,
} from "@/lib/research-annotations";

export type ResearchAnnotationActor = {
  id: string;
  role: string;
};

export type TagCountScope = "STUDENT" | ResearchUsageKind;

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function toTagSummary(tag: {
  id: string;
  name: string;
  color: string;
}): ResearchTagSummary {
  return {
    id: tag.id,
    name: tag.name,
    color: normalizeTagColor(tag.color),
  };
}

function formatRevision(id: string, version: number): string {
  return `${id}:${version}`;
}

function toAnnotationSummary(
  row: {
    id: string;
    description: string;
    version: number;
    updatedAt: Date;
    tags: Array<{ tag: { id: string; name: string; color: string } }>;
  } | null,
): ResearchAnnotationSummary {
  if (!row) return emptyAnnotationSummary();
  return {
    description: row.description,
    tags: row.tags
      .map((entry) => toTagSummary(entry.tag))
      .sort((a, b) => a.name.localeCompare(b.name)),
    revision: formatRevision(row.id, row.version),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Verifies that a target entity exists before attaching an annotation.
 * Supports archival deleted students (via retained records) and durable
 * ExamResults whose QuizAttempt may have been removed.
 */
async function targetExists(
  tx: Prisma.TransactionClient,
  targetType: ResearchAnnotationTargetType,
  targetId: string,
): Promise<boolean> {
  switch (targetType) {
    case "STUDENT": {
      const live = await tx.student.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      if (live) return true;
      const [er, sim, mat, prac, coach] = await Promise.all([
        tx.examResult.findFirst({
          where: { studentId: targetId },
          select: { id: true },
        }),
        tx.simulationSession.findFirst({
          where: { studentId: targetId },
          select: { id: true },
        }),
        tx.learningResourceSession.findFirst({
          where: { studentId: targetId },
          select: { id: true },
        }),
        tx.quizPracticeAttempt.findFirst({
          where: { studentId: targetId },
          select: { id: true },
        }),
        tx.wrongAnswerCoachSession.findFirst({
          where: { studentId: targetId },
          select: { id: true },
        }),
      ]);
      return Boolean(er || sim || mat || prac || coach);
    }
    case "USAGE_QUIZ_ATTEMPT": {
      const [attempt, result] = await Promise.all([
        tx.quizAttempt.findUnique({
          where: { id: targetId },
          select: { id: true },
        }),
        tx.examResult.findUnique({
          where: { quizAttemptId: targetId },
          select: { id: true },
        }),
      ]);
      return Boolean(attempt || result);
    }
    case "USAGE_PRACTICE": {
      const row = await tx.quizPracticeAttempt.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      return Boolean(row);
    }
    case "USAGE_SIMULATION": {
      const row = await tx.simulationSession.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      return Boolean(row);
    }
    case "USAGE_MATERIAL": {
      const row = await tx.learningResourceSession.findUnique({
        where: { id: targetId },
        select: { id: true },
      });
      return Boolean(row);
    }
  }
}

/**
 * Loads all shared research tags along with usage counts scoped to the current
 * view (live students, or visible rows of the selected usage kind), plus
 * overall student/usage counts for tag management.
 */
export async function listResearchTagsWithCounts(
  scope?: TagCountScope,
): Promise<ResearchTagFilterOption[]> {
  const [tags, totalBreakdowns, scopedCounts] = await Promise.all([
    prisma.researchTag.findMany({
      orderBy: [{ name: "asc" }],
      select: { id: true, name: true, color: true },
    }),
    prisma.$queryRaw<
      Array<{
        tagId: string;
        studentCount: number | bigint;
        usageCount: number | bigint;
      }>
    >(Prisma.sql`
      SELECT
        rat.tagId AS tagId,
        SUM(CASE WHEN ra.targetType = 'STUDENT' THEN 1 ELSE 0 END) AS studentCount,
        SUM(CASE WHEN ra.targetType <> 'STUDENT' THEN 1 ELSE 0 END) AS usageCount
      FROM "ResearchAnnotationTag" rat
      INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
      GROUP BY rat.tagId
    `),
    scope ? queryScopedTagCounts(scope) : Promise.resolve(null),
  ]);

  const breakdownMap = new Map(
    totalBreakdowns.map((r) => [
      r.tagId,
      {
        studentCount: Number(r.studentCount),
        usageCount: Number(r.usageCount),
      },
    ]),
  );

  const items: ResearchTagFilterOption[] = tags.map((tag) => {
    const totals = breakdownMap.get(tag.id) ?? {
      studentCount: 0,
      usageCount: 0,
    };
    const count = scopedCounts
      ? (scopedCounts.get(tag.id) ?? 0)
      : totals.studentCount + totals.usageCount;
    return {
      id: tag.id,
      name: tag.name,
      color: normalizeTagColor(tag.color),
      count,
      studentCount: totals.studentCount,
      usageCount: totals.usageCount,
    };
  });

  items.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return items;
}

async function queryScopedTagCounts(
  scope: TagCountScope,
): Promise<Map<string, number>> {
  let rows: Array<{ tagId: string; cnt: number | bigint }>;
  switch (scope) {
    case "STUDENT":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT s.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "Student" s ON s.id = ra.targetId
        INNER JOIN "User" u ON u.id = s.userId
        WHERE ra.targetType = 'STUDENT' AND u.role = 'STUDENT'
        GROUP BY rat.tagId
      `);
      break;
    case "results":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT er.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "ExamResult" er ON er.quizAttemptId = ra.targetId
        WHERE ra.targetType = 'USAGE_QUIZ_ATTEMPT'
        GROUP BY rat.tagId
      `);
      break;
    case "attempts":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT qa.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "QuizAttempt" qa ON qa.id = ra.targetId
        WHERE ra.targetType = 'USAGE_QUIZ_ATTEMPT' AND qa.completedAt IS NULL
        GROUP BY rat.tagId
      `);
      break;
    case "practice":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT qpa.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "QuizPracticeAttempt" qpa ON qpa.id = ra.targetId
        WHERE ra.targetType = 'USAGE_PRACTICE'
        GROUP BY rat.tagId
      `);
      break;
    case "simulations":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT ss.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "SimulationSession" ss ON ss.id = ra.targetId
        WHERE ra.targetType = 'USAGE_SIMULATION'
        GROUP BY rat.tagId
      `);
      break;
    case "materials":
      rows = await prisma.$queryRaw(Prisma.sql`
        SELECT rat.tagId AS tagId, COUNT(DISTINCT lrs.id) AS cnt
        FROM "ResearchAnnotationTag" rat
        INNER JOIN "ResearchAnnotation" ra ON ra.id = rat.annotationId
        INNER JOIN "LearningResourceSession" lrs ON lrs.id = ra.targetId
        WHERE ra.targetType = 'USAGE_MATERIAL'
        GROUP BY rat.tagId
      `);
      break;
  }
  return new Map(rows.map((r) => [r.tagId, Number(r.cnt)]));
}

/** Batch-loads annotations for a single page of targets (<= 100 IDs). */
export async function loadAnnotationsForTargets(
  targetType: ResearchAnnotationTargetType,
  targetIds: readonly string[],
): Promise<Map<string, ResearchAnnotationSummary>> {
  const map = new Map<string, ResearchAnnotationSummary>();
  const unique = [...new Set(targetIds.filter(Boolean))];
  if (unique.length === 0) return map;

  const rows = await prisma.researchAnnotation.findMany({
    where: { targetType, targetId: { in: unique } },
    select: {
      id: true,
      targetId: true,
      description: true,
      version: true,
      updatedAt: true,
      tags: {
        select: {
          tag: { select: { id: true, name: true, color: true } },
        },
      },
    },
  });

  for (const row of rows) {
    map.set(row.targetId, toAnnotationSummary(row));
  }
  return map;
}

export async function loadSingleAnnotation(
  targetType: ResearchAnnotationTargetType,
  targetId: string,
): Promise<ResearchAnnotationSummary> {
  const row = await prisma.researchAnnotation.findUnique({
    where: { targetType_targetId: { targetType, targetId } },
    select: {
      id: true,
      description: true,
      version: true,
      updatedAt: true,
      tags: {
        select: {
          tag: { select: { id: true, name: true, color: true } },
        },
      },
    },
  });
  return toAnnotationSummary(row);
}

export type CreateTagResult =
  | { ok: true; tag: ResearchTagSummary }
  | {
      ok: false;
      status: 400 | 409;
      error: string;
      existingTag?: ResearchTagSummary;
    };

/**
 * Every write path below runs inside `prisma.$transaction(async (tx) => ...)`
 * so it acquires `@prisma/adapter-better-sqlite3`'s transaction mutex —
 * preventing unrelated rolling-back transactions (e.g. password reset) from
 * sweeping in standalone writes AND ensuring multi-statement annotation edits
 * roll back atomically on any failure.
 */
export async function createResearchTag(
  actor: ResearchAnnotationActor,
  input: { name: string; color?: ResearchTagColor },
): Promise<CreateTagResult> {
  if (hasTagControlChars(input.name)) {
    return {
      ok: false,
      status: 400,
      error: "Tag name cannot contain control characters.",
    };
  }
  const name = normalizeTagName(input.name);
  if (!name || name.length > MAX_TAG_NAME_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Tag name must be between 1 and ${MAX_TAG_NAME_LENGTH} characters.`,
    };
  }
  const normalizedName = normalizeTagKey(name);
  const color = normalizeTagColor(input.color);

  let result: CreateTagResult;
  try {
    result = await prisma.$transaction(async (tx): Promise<CreateTagResult> => {
      const existing = await tx.researchTag.findUnique({
        where: { normalizedName },
        select: { id: true, name: true, color: true },
      });
      if (existing) {
        return {
          ok: false,
          status: 409,
          error: "A tag with this name already exists.",
          existingTag: toTagSummary(existing),
        };
      }
      const created = await tx.researchTag.create({
        data: {
          name,
          normalizedName,
          color,
          createdById: actor.id,
        },
        select: { id: true, name: true, color: true },
      });
      return { ok: true, tag: toTagSummary(created) };
    });
  } catch (error) {
    if (isPrismaErrorCode(error, "P2002")) {
      const raced = await prisma.researchTag.findUnique({
        where: { normalizedName },
        select: { id: true, name: true, color: true },
      });
      return {
        ok: false,
        status: 409,
        error: "A tag with this name already exists.",
        existingTag: raced ? toTagSummary(raced) : undefined,
      };
    }
    throw error;
  }

  if (result.ok) {
    await logSystemEvent({
      category: "AUDIT",
      type: "RESEARCH_TAG_CREATED",
      message: `${actor.role} ${actor.id} created research tag ${result.tag.id}`,
      userId: actor.id,
      metadata: {
        tagId: result.tag.id,
        color: result.tag.color,
        role: actor.role,
      },
    });
  }

  return result;
}

export type UpdateTagResult =
  | { ok: true; tag: ResearchTagSummary }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
      existingTag?: ResearchTagSummary;
    };

export async function updateResearchTag(
  actor: ResearchAnnotationActor,
  tagId: string,
  input: { name?: string; color?: ResearchTagColor },
): Promise<UpdateTagResult> {
  if (!tagId || tagId.length > MAX_ANNOTATION_ID_LENGTH) {
    return { ok: false, status: 400, error: "Invalid tag ID." };
  }

  const data: {
    name?: string;
    normalizedName?: string;
    color?: ResearchTagColor;
  } = {};

  if (input.name !== undefined) {
    if (hasTagControlChars(input.name)) {
      return {
        ok: false,
        status: 400,
        error: "Tag name cannot contain control characters.",
      };
    }
    const name = normalizeTagName(input.name);
    if (!name || name.length > MAX_TAG_NAME_LENGTH) {
      return {
        ok: false,
        status: 400,
        error: `Tag name must be between 1 and ${MAX_TAG_NAME_LENGTH} characters.`,
      };
    }
    data.name = name;
    data.normalizedName = normalizeTagKey(name);
  }

  if (input.color !== undefined) {
    data.color = normalizeTagColor(input.color);
  }

  if (Object.keys(data).length === 0) {
    return {
      ok: false,
      status: 400,
      error: "Provide a name or color to update.",
    };
  }

  let result: UpdateTagResult;
  try {
    result = await prisma.$transaction(async (tx): Promise<UpdateTagResult> => {
      const current = await tx.researchTag.findUnique({
        where: { id: tagId },
        select: { id: true },
      });
      if (!current) {
        return { ok: false, status: 404, error: "Tag not found." };
      }
      if (data.normalizedName) {
        const dup = await tx.researchTag.findUnique({
          where: { normalizedName: data.normalizedName },
          select: { id: true, name: true, color: true },
        });
        if (dup && dup.id !== tagId) {
          return {
            ok: false,
            status: 409,
            error: "Another tag already uses this name.",
            existingTag: toTagSummary(dup),
          };
        }
      }
      const updated = await tx.researchTag.update({
        where: { id: tagId },
        data,
        select: { id: true, name: true, color: true },
      });
      return { ok: true, tag: toTagSummary(updated) };
    });
  } catch (error) {
    if (isPrismaErrorCode(error, "P2025")) {
      return { ok: false, status: 404, error: "Tag not found." };
    }
    if (isPrismaErrorCode(error, "P2002") && data.normalizedName) {
      const dup = await prisma.researchTag.findUnique({
        where: { normalizedName: data.normalizedName },
        select: { id: true, name: true, color: true },
      });
      return {
        ok: false,
        status: 409,
        error: "Another tag already uses this name.",
        existingTag: dup ? toTagSummary(dup) : undefined,
      };
    }
    throw error;
  }

  if (result.ok) {
    await logSystemEvent({
      category: "AUDIT",
      type: "RESEARCH_TAG_UPDATED",
      message: `${actor.role} ${actor.id} updated research tag ${result.tag.id}`,
      userId: actor.id,
      metadata: {
        tagId: result.tag.id,
        color: result.tag.color,
        role: actor.role,
      },
    });
  }

  return result;
}

export type DeleteTagResult =
  { ok: true } | { ok: false; status: 400 | 404; error: string };

export async function deleteResearchTag(
  actor: ResearchAnnotationActor,
  tagId: string,
): Promise<DeleteTagResult> {
  if (!tagId || tagId.length > MAX_ANNOTATION_ID_LENGTH) {
    return { ok: false, status: 400, error: "Invalid tag ID." };
  }

  const result = await prisma.$transaction(
    async (tx): Promise<DeleteTagResult> => {
      const nowIso = new Date().toISOString();
      // Bump version on every annotation using this tag BEFORE deleting the tag
      // (which cascades ResearchAnnotationTag) so stale open editors receive
      // 409 Conflict instead of 400. Updates 0 rows if tagId does not exist.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "ResearchAnnotation"
        SET version = version + 1, updatedAt = ${nowIso}
        WHERE id IN (
          SELECT annotationId FROM "ResearchAnnotationTag" WHERE tagId = ${tagId}
        )
      `);

      const deleted = await tx.researchTag.deleteMany({
        where: { id: tagId },
      });
      if (deleted.count === 0) {
        return { ok: false, status: 404, error: "Tag not found." };
      }

      // Set-based cleanup avoids SQLite bind-parameter limits even when a tag
      // was assigned to >1,000 targets.
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "ResearchAnnotation"
        WHERE description = ''
          AND NOT EXISTS (
            SELECT 1 FROM "ResearchAnnotationTag" rat
            WHERE rat.annotationId = "ResearchAnnotation".id
          )
      `);

      return { ok: true };
    },
  );

  if (result.ok) {
    await logSystemEvent({
      category: "AUDIT",
      type: "RESEARCH_TAG_DELETED",
      message: `${actor.role} ${actor.id} deleted research tag ${tagId}`,
      userId: actor.id,
      metadata: { tagId, role: actor.role },
    });
  }

  return result;
}

export type UpsertAnnotationResult =
  | { ok: true; annotation: ResearchAnnotationSummary }
  | {
      ok: false;
      status: 400 | 404 | 409;
      error: string;
      currentAnnotation?: ResearchAnnotationSummary;
    };

export async function upsertResearchAnnotation(
  actor: ResearchAnnotationActor,
  input: {
    targetType: ResearchAnnotationTargetType;
    targetId: string;
    description: string;
    tagIds: string[];
    expectedRevision?: string | null;
  },
): Promise<UpsertAnnotationResult> {
  const targetId = input.targetId.trim();
  if (!targetId || targetId.length > MAX_ANNOTATION_ID_LENGTH) {
    return { ok: false, status: 400, error: "Invalid targetId." };
  }
  if (hasNullByte(input.description)) {
    return {
      ok: false,
      status: 400,
      error: "Description cannot contain NUL characters.",
    };
  }
  const description = normalizeDescription(input.description);
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`,
    };
  }
  const descriptionNormalized = normalizeDescriptionSearch(description);

  const uniqueTagIds = [
    ...new Set(input.tagIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (uniqueTagIds.length > MAX_TAGS_PER_ANNOTATION) {
    return {
      ok: false,
      status: 400,
      error: `At most ${MAX_TAGS_PER_ANNOTATION} tags can be assigned to one item.`,
    };
  }
  if (uniqueTagIds.some((id) => id.length > MAX_ANNOTATION_ID_LENGTH)) {
    return { ok: false, status: 400, error: "Invalid tagId." };
  }

  let result: UpsertAnnotationResult;
  try {
    result = await prisma.$transaction(
      async (tx): Promise<UpsertAnnotationResult> => {
        const exists = await targetExists(tx, input.targetType, targetId);
        if (!exists) {
          return {
            ok: false,
            status: 404,
            error: "Target student or usage record not found.",
          };
        }

        const existing = await tx.researchAnnotation.findUnique({
          where: {
            targetType_targetId: {
              targetType: input.targetType,
              targetId,
            },
          },
          select: {
            id: true,
            description: true,
            version: true,
            updatedAt: true,
            tags: {
              select: {
                tagId: true,
                tag: { select: { id: true, name: true, color: true } },
              },
            },
          },
        });

        const currentRevision = existing
          ? formatRevision(existing.id, existing.version)
          : null;
        if (
          input.expectedRevision !== undefined &&
          currentRevision !== input.expectedRevision
        ) {
          return {
            ok: false,
            status: 409,
            error:
              "This annotation was updated by someone else. Review the latest version before saving.",
            currentAnnotation: toAnnotationSummary(existing),
          };
        }

        if (uniqueTagIds.length > 0) {
          const validTags = await tx.researchTag.findMany({
            where: { id: { in: uniqueTagIds } },
            select: { id: true },
          });
          if (validTags.length !== uniqueTagIds.length) {
            return {
              ok: false,
              status: 400,
              error: "One or more selected tags no longer exist.",
            };
          }
        }

        // Remove empty annotations completely so filters & counts stay exact.
        if (description === "" && uniqueTagIds.length === 0) {
          if (existing) {
            await tx.researchAnnotation.deleteMany({
              where: { id: existing.id, version: existing.version },
            });
          }
          return { ok: true, annotation: emptyAnnotationSummary() };
        }

        const now = new Date();
        let annotationId: string;
        if (existing) {
          annotationId = existing.id;
          const updated = await tx.researchAnnotation.updateMany({
            where: { id: existing.id, version: existing.version },
            data: {
              description,
              descriptionNormalized,
              version: { increment: 1 },
              updatedById: actor.id,
              updatedAt: now,
            },
          });
          if (updated.count === 0) {
            const latest = await tx.researchAnnotation.findUnique({
              where: {
                targetType_targetId: {
                  targetType: input.targetType,
                  targetId,
                },
              },
              select: {
                id: true,
                description: true,
                version: true,
                updatedAt: true,
                tags: {
                  select: {
                    tag: { select: { id: true, name: true, color: true } },
                  },
                },
              },
            });
            return {
              ok: false,
              status: 409,
              error:
                "This annotation was updated by someone else. Review the latest version before saving.",
              currentAnnotation: toAnnotationSummary(latest),
            };
          }
        } else {
          const created = await tx.researchAnnotation.create({
            data: {
              targetType: input.targetType,
              targetId,
              description,
              descriptionNormalized,
              version: 1,
              createdById: actor.id,
              updatedById: actor.id,
              createdAt: now,
              updatedAt: now,
            },
            select: { id: true },
          });
          annotationId = created.id;
        }

        // Diff-based sync preserves createdById & createdAt on unchanged tags.
        // Any failure here throws and rolls back the entire transaction atomically.
        const existingTagIds = new Set(
          (existing?.tags ?? []).map((entry) => entry.tagId),
        );
        const nextTagIds = new Set(uniqueTagIds);
        const toRemove = [...existingTagIds].filter(
          (id) => !nextTagIds.has(id),
        );
        const toAdd = uniqueTagIds.filter((id) => !existingTagIds.has(id));

        if (toRemove.length > 0) {
          await tx.researchAnnotationTag.deleteMany({
            where: { annotationId, tagId: { in: toRemove } },
          });
        }
        if (toAdd.length > 0) {
          await tx.researchAnnotationTag.createMany({
            data: toAdd.map((tagId) => ({
              annotationId,
              tagId,
              createdById: actor.id,
            })),
          });
        }

        const fresh = await tx.researchAnnotation.findUnique({
          where: { id: annotationId },
          select: {
            id: true,
            description: true,
            version: true,
            updatedAt: true,
            tags: {
              select: {
                tag: { select: { id: true, name: true, color: true } },
              },
            },
          },
        });
        return { ok: true, annotation: toAnnotationSummary(fresh) };
      },
    );
  } catch (error) {
    if (isPrismaErrorCode(error, "P2002")) {
      return {
        ok: false,
        status: 409,
        error:
          "This annotation was updated by someone else. Review the latest version before saving.",
        currentAnnotation: await loadSingleAnnotation(
          input.targetType,
          targetId,
        ),
      };
    }
    if (isPrismaErrorCode(error, "P2003")) {
      return {
        ok: false,
        status: 400,
        error: "One or more selected tags no longer exist.",
      };
    }
    throw error;
  }

  if (result.ok) {
    await logSystemEvent({
      category: "AUDIT",
      type: "RESEARCH_ANNOTATION_UPDATED",
      message: `${actor.role} ${actor.id} updated research annotation on ${input.targetType}:${targetId}`,
      userId: actor.id,
      metadata: {
        targetType: input.targetType,
        targetId,
        tagCount: result.annotation.tags.length,
        hasDescription: result.annotation.description.length > 0,
        role: actor.role,
      },
    });
  }

  return result;
}
