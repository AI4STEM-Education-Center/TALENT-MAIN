import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireStatsUser } from "@/lib/stats-access";
import { formatDurationMs } from "@/lib/simulation-stats";
import {
  simulationSurfaceLabel,
  simulationViewportLabel,
} from "@/lib/simulation-telemetry";
import { resourceSurfaceLabel } from "@/lib/resource-telemetry";
import {
  USAGE_KINDS,
  buildAdminUsageHref,
  buildAdminUsageSearchParams,
  type UsageKind,
} from "@/lib/admin-usage-params";
import {
  emptyAnnotationSummary,
  MAX_SELECTED_TAGS,
  normalizeTagKey,
  parseTagIdList,
  sanitizeSearchQuery,
  usageKindToTargetType,
  type ResearchAnnotationSummary,
  type ResearchAnnotationTargetType,
  type ResearchTagFilterOption,
  type TagFilterMatchMode,
} from "@/lib/research-annotations";
import {
  listResearchTagsWithCounts,
  loadAnnotationsForTargets,
} from "@/lib/research-annotations-server";

export {
  USAGE_KINDS,
  buildAdminUsageHref,
  buildAdminUsageSearchParams,
  type UsageKind,
};

export type AdminSearchParams = Record<string, string | string[] | undefined>;
export const PAGE_SIZE = 50;

export const searchValue = (value: string | string[] | undefined) =>
  typeof value === "string" ? value.trim() : "";

function searchValues(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function pageNumber(value: string | string[] | undefined) {
  const page = Number(searchValue(value));
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, 1_000_000) : 1;
}

function escapeLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function likePattern(value: string): string {
  return `%${escapeLike(value)}%`;
}

type UsageRecord = {
  id: string;
  annotationTargetId: string;
  studentId: string;
  classId: string | null;
  quizId: string | null;
  title: string;
  startedAt: Date;
  completedAt: Date | null;
  detail: string;
  studentName?: string | null;
  className?: string;
  href?: string;
  /** Launch surface, for explaining why a session has no class. */
  surface?: string;
  attemptId?: string | null;
  /** Replaces the quiz line under the activity title. */
  subtitle?: string;
};

type UsageKindSqlConfig = {
  tableSql: Prisma.Sql;
  targetType: ResearchAnnotationTargetType;
  targetIdSql: Prisma.Sql;
  sortEpochMsSql: Prisma.Sql;
  extraWhere: Prisma.Sql | null;
  hasStudentNameSnapshot: boolean;
};

/**
 * Static compile-time per-kind SQL table & column map (never interpolated from
 * user input). Keeps count and pagination queries on one shared scope and
 * avoids SQLite P2029 bind-parameter limits for large result sets.
 */
const USAGE_KIND_SQL: Record<UsageKind, UsageKindSqlConfig> = {
  results: {
    tableSql: Prisma.raw('"ExamResult"'),
    targetType: "USAGE_QUIZ_ATTEMPT",
    targetIdSql: Prisma.raw("t.quizAttemptId"),
    sortEpochMsSql: Prisma.raw(
      "CAST(ROUND(CASE WHEN typeof(t.completedAt) IN ('integer', 'real') THEN t.completedAt ELSE unixepoch(t.completedAt, 'subsec') * 1000.0 END) AS INTEGER)",
    ),
    extraWhere: null,
    hasStudentNameSnapshot: true,
  },
  attempts: {
    tableSql: Prisma.raw('"QuizAttempt"'),
    targetType: "USAGE_QUIZ_ATTEMPT",
    targetIdSql: Prisma.raw("t.id"),
    sortEpochMsSql: Prisma.raw(
      "CAST(ROUND(CASE WHEN typeof(t.startedAt) IN ('integer', 'real') THEN t.startedAt ELSE unixepoch(t.startedAt, 'subsec') * 1000.0 END) AS INTEGER)",
    ),
    extraWhere: Prisma.raw("t.completedAt IS NULL"),
    hasStudentNameSnapshot: false,
  },
  practice: {
    tableSql: Prisma.raw('"QuizPracticeAttempt"'),
    targetType: "USAGE_PRACTICE",
    targetIdSql: Prisma.raw("t.id"),
    sortEpochMsSql: Prisma.raw(
      "CAST(ROUND(CASE WHEN typeof(t.startedAt) IN ('integer', 'real') THEN t.startedAt ELSE unixepoch(t.startedAt, 'subsec') * 1000.0 END) AS INTEGER)",
    ),
    extraWhere: null,
    hasStudentNameSnapshot: false,
  },
  simulations: {
    tableSql: Prisma.raw('"SimulationSession"'),
    targetType: "USAGE_SIMULATION",
    targetIdSql: Prisma.raw("t.id"),
    sortEpochMsSql: Prisma.raw(
      "CAST(ROUND(CASE WHEN typeof(t.startedAt) IN ('integer', 'real') THEN t.startedAt ELSE unixepoch(t.startedAt, 'subsec') * 1000.0 END) AS INTEGER)",
    ),
    extraWhere: null,
    hasStudentNameSnapshot: false,
  },
  materials: {
    tableSql: Prisma.raw('"LearningResourceSession"'),
    targetType: "USAGE_MATERIAL",
    targetIdSql: Prisma.raw("t.id"),
    sortEpochMsSql: Prisma.raw(
      "CAST(ROUND(CASE WHEN typeof(t.openedAt) IN ('integer', 'real') THEN t.openedAt ELSE unixepoch(t.openedAt, 'subsec') * 1000.0 END) AS INTEGER)",
    ),
    extraWhere: null,
    hasStudentNameSnapshot: false,
  },
};

/**
 * Class cell for a record stored without a class. Computed at read time from
 * the stored surface, so every existing row gets the current wording. The
 * session routes leave classId null on purpose for self-directed library
 * opens (simulations always; materials when shared with several of the
 * student's classes), and when a results-page open couldn't be tied to a
 * verified attempt in a class that assigns the quiz.
 */
export function unassignedClassLabel(row: {
  surface?: string;
  attemptId?: string | null;
}): { label: string; note: string } {
  switch (row.surface) {
    case "library":
      return {
        label: "Simulations library",
        note: "Self-directed open, not tied to a class",
      };
    case "materials_library":
      return {
        label: "Course materials library",
        note: "Self-directed open of a material shared with more than one of the student's classes",
      };
    case "coach_recommendation":
      return {
        label: "Wrong-answer coach",
        note: "Recommended in the coach without a verified class",
      };
    case "assistant_recommendation":
      return {
        label: "Study assistant",
        note: "Recommended in the assistant without a verified class",
      };
    case undefined:
      return { label: "No class recorded", note: "" };
    default:
      return {
        label: "No class recorded",
        note: row.attemptId
          ? "Opened from quiz results whose class no longer assigns this quiz"
          : "Opened from quiz results without a verified attempt",
      };
  }
}

async function queryUsagePageIds(opts: {
  kind: UsageKind;
  studentId: string;
  classId: string;
  q: string;
  tagIds: string[];
  tagMatch: TagFilterMatchMode;
  hasDescription: boolean;
  page: number;
}): Promise<{ total: number; pageIds: string[] }> {
  const cfg = USAGE_KIND_SQL[opts.kind];
  const conditions: Prisma.Sql[] = [Prisma.sql`1 = 1`];

  if (cfg.extraWhere) {
    conditions.push(cfg.extraWhere);
  }
  if (opts.studentId) {
    conditions.push(Prisma.sql`t.studentId = ${opts.studentId}`);
  }
  if (opts.classId) {
    conditions.push(Prisma.sql`t.classId = ${opts.classId}`);
  }
  if (opts.q) {
    const pattern = likePattern(opts.q);
    const normalizedDescPattern = likePattern(
      opts.q.normalize("NFC").toLowerCase(),
    );
    const normalizedTagPattern = likePattern(normalizeTagKey(opts.q));
    const orClauses: Prisma.Sql[] = [
      Prisma.sql`u.firstName LIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`u.lastName LIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`(u.firstName || ' ' || u.lastName) LIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`u.email LIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`u.username LIKE ${pattern} ESCAPE '\\'`,
      Prisma.sql`EXISTS (
        SELECT 1
        FROM "ResearchAnnotation" ra
        LEFT JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        LEFT JOIN "ResearchTag" rt ON rt.id = rat.tagId
        WHERE ra.targetType = ${cfg.targetType}
          AND ra.targetId = ${cfg.targetIdSql}
          AND (
            ra.descriptionNormalized LIKE ${normalizedDescPattern} ESCAPE '\\'
            OR rt.normalizedName LIKE ${normalizedTagPattern} ESCAPE '\\'
          )
      )`,
    ];
    if (cfg.hasStudentNameSnapshot) {
      orClauses.push(Prisma.sql`t.studentName LIKE ${pattern} ESCAPE '\\'`);
    }
    conditions.push(Prisma.sql`(${Prisma.join(orClauses, " OR ")})`);
  }

  if (opts.tagIds.length > 0) {
    const idList = Prisma.join(opts.tagIds.map((id) => Prisma.sql`${id}`));
    if (opts.tagMatch === "all" && opts.tagIds.length > 1) {
      conditions.push(Prisma.sql`(
        SELECT COUNT(DISTINCT rat.tagId)
        FROM "ResearchAnnotation" ra
        INNER JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        WHERE ra.targetType = ${cfg.targetType}
          AND ra.targetId = ${cfg.targetIdSql}
          AND rat.tagId IN (${idList})
      ) = ${opts.tagIds.length}`);
    } else {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1
        FROM "ResearchAnnotation" ra
        INNER JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        WHERE ra.targetType = ${cfg.targetType}
          AND ra.targetId = ${cfg.targetIdSql}
          AND rat.tagId IN (${idList})
      )`);
    }
  }

  if (opts.hasDescription) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1
      FROM "ResearchAnnotation" ra
      WHERE ra.targetType = ${cfg.targetType}
        AND ra.targetId = ${cfg.targetIdSql}
        AND ra.description <> ''
    )`);
  }

  const whereSql = Prisma.join(conditions, " AND ");
  const offset = (opts.page - 1) * PAGE_SIZE;

  const [countRows, idRows] = await Promise.all([
    prisma.$queryRaw<Array<{ total: number | bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total
      FROM ${cfg.tableSql} t
      LEFT JOIN "Student" s ON s.id = t.studentId
      LEFT JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
    `),
    prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT t.id AS id
      FROM ${cfg.tableSql} t
      LEFT JOIN "Student" s ON s.id = t.studentId
      LEFT JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
      ORDER BY ${cfg.sortEpochMsSql} DESC, t.id DESC
      LIMIT ${PAGE_SIZE} OFFSET ${offset}
    `),
  ]);

  return {
    total: Number(countRows[0]?.total ?? 0),
    pageIds: idRows.map((row) => row.id),
  };
}

function orderByIds<T extends { id: string }>(
  rows: readonly T[],
  ids: readonly string[],
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered: T[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row) ordered.push(row);
  }
  return ordered;
}

/** Admin-data (admin + research scientist), paginated reads of the recorded activity, including durable archives. */
export async function getAdminUsage(params: AdminSearchParams) {
  await requireStatsUser("admin");
  const requestedKind = searchValue(params.kind);
  const kind: UsageKind = Object.hasOwn(USAGE_KINDS, requestedKind)
    ? (requestedKind as UsageKind)
    : "results";
  const page = pageNumber(params.page);
  const studentId = searchValue(params.studentId);
  const classId = searchValue(params.classId);
  const q = sanitizeSearchQuery(searchValue(params.q));

  const parsedTags = parseTagIdList(searchValues(params.tagId), {
    strict: false,
    maxItems: MAX_SELECTED_TAGS,
  });
  const tagIds = parsedTags.ok ? parsedTags.value : [];
  const rawTagMatch = searchValue(params.tagMatch);
  const tagMatch: TagFilterMatchMode = rawTagMatch === "all" ? "all" : "any";
  const rawHasDesc = searchValue(params.hasDescription);
  const hasDescription = rawHasDesc === "1" || rawHasDesc === "true";

  const [{ total, pageIds }, tags] = await Promise.all([
    queryUsagePageIds({
      kind,
      studentId,
      classId,
      q,
      tagIds,
      tagMatch,
      hasDescription,
      page,
    }),
    listResearchTagsWithCounts(kind),
  ]);

  let records: UsageRecord[] = [];

  if (pageIds.length > 0) {
    if (kind === "results") {
      const rows = orderByIds(
        await prisma.examResult.findMany({
          where: { id: { in: pageIds } },
          select: {
            id: true,
            quizAttemptId: true,
            studentId: true,
            classId: true,
            quizId: true,
            studentName: true,
            className: true,
            quizName: true,
            practiceVersionName: true,
            completedAt: true,
            score: true,
          },
        }),
        pageIds,
      );
      records = rows.map((row) => ({
        ...row,
        annotationTargetId: row.quizAttemptId,
        title: row.practiceVersionName
          ? `${row.quizName} (alternative: ${row.practiceVersionName})`
          : row.quizName,
        startedAt: row.completedAt,
        completedAt: null,
        detail: `${Math.round(row.score * 100) / 100}%`,
        href: `/admin/classes/${row.classId}/students/${row.studentId}/attempts/${row.quizAttemptId}`,
      }));
    } else if (kind === "attempts") {
      const rows = orderByIds(
        await prisma.quizAttempt.findMany({
          where: { id: { in: pageIds } },
          select: {
            id: true,
            studentId: true,
            classId: true,
            quizId: true,
            startedAt: true,
            completedAt: true,
            practiceVersionName: true,
          },
        }),
        pageIds,
      );
      records = rows.map((row) => ({
        ...row,
        annotationTargetId: row.id,
        title: row.practiceVersionName
          ? `Quiz (alternative: ${row.practiceVersionName})`
          : "Quiz",
        detail: "In progress",
      }));
    } else if (kind === "practice") {
      const rows = orderByIds(
        await prisma.quizPracticeAttempt.findMany({
          where: { id: { in: pageIds } },
          select: {
            id: true,
            studentId: true,
            classId: true,
            quizId: true,
            versionName: true,
            score: true,
            startedAt: true,
            completedAt: true,
          },
        }),
        pageIds,
      );
      records = rows.map((row) => ({
        ...row,
        annotationTargetId: row.id,
        title: row.versionName,
        detail: row.completedAt
          ? `Completed · ${row.score === null ? "—" : `${Math.round(row.score * 100) / 100}%`}`
          : "In progress",
      }));
    } else if (kind === "materials") {
      const rows = orderByIds(
        await prisma.learningResourceSession.findMany({
          where: { id: { in: pageIds } },
          select: {
            id: true,
            studentId: true,
            classId: true,
            quizId: true,
            attemptId: true,
            materialId: true,
            materialTitle: true,
            surface: true,
            recommended: true,
            pageStart: true,
            pageEnd: true,
            openedAt: true,
            endedAt: true,
            dwellMs: true,
            activeMs: true,
            clickCount: true,
            pdfOpenCount: true,
            pagesViewed: true,
          },
        }),
        pageIds,
      );
      const materials = await prisma.learningMaterial.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.materialId))] } },
        select: { id: true, title: true, originalName: true },
      });
      const current = new Map(materials.map((m) => [m.id, m]));
      records = rows.map((row) => {
        const material = current.get(row.materialId);
        const pages =
          row.pageStart === null
            ? ""
            : row.pageEnd === null || row.pageEnd === row.pageStart
              ? ` p. ${row.pageStart}`
              : ` pp. ${row.pageStart}–${row.pageEnd}`;
        return {
          id: row.id,
          annotationTargetId: row.id,
          studentId: row.studentId,
          classId: row.classId,
          quizId: row.quizId,
          attemptId: row.attemptId,
          surface: row.surface,
          title:
            material?.title ||
            material?.originalName ||
            (row.materialTitle
              ? `${row.materialTitle} (removed)`
              : "Removed material"),
          href: material ? `/admin/materials/${row.materialId}` : undefined,
          subtitle: row.recommended
            ? `Recommended${pages}`
            : "Self-directed reading",
          startedAt: row.openedAt,
          completedAt: row.endedAt,
          detail: `${formatDurationMs(row.activeMs)} active / ${formatDurationMs(row.dwellMs)} visible · ${row.pagesViewed} ${row.pagesViewed === 1 ? "page" : "pages"} viewed · ${row.clickCount} clicks · ${row.pdfOpenCount} PDF opens · ${resourceSurfaceLabel(row.surface)}`,
        };
      });
    } else {
      const rows = orderByIds(
        await prisma.simulationSession.findMany({
          where: { id: { in: pageIds } },
          select: {
            id: true,
            studentId: true,
            classId: true,
            quizId: true,
            attemptId: true,
            simulationId: true,
            startedAt: true,
            endedAt: true,
            activeMs: true,
            dwellMs: true,
            interactionCount: true,
            paramChanges: true,
            surface: true,
            viewport: true,
          },
        }),
        pageIds,
      );
      const simulations = await prisma.questionSimulation.findMany({
        where: {
          id: { in: [...new Set(rows.map((row) => row.simulationId))] },
        },
        select: { id: true, title: true },
      });
      const titles = new Map(simulations.map((sim) => [sim.id, sim.title]));
      records = rows.map((row) => ({
        ...row,
        annotationTargetId: row.id,
        title: titles.get(row.simulationId) || "Removed simulation",
        completedAt: row.endedAt,
        detail: `${formatDurationMs(row.activeMs)} active / ${formatDurationMs(row.dwellMs)} open · ${row.interactionCount} interactions · ${row.paramChanges} control changes · ${simulationSurfaceLabel(row.surface)} (${simulationViewportLabel(row.viewport, row.surface)})`,
      }));
    }
  }

  const annotationTargetType = usageKindToTargetType(kind);
  const unassignedStudentIds = [
    ...new Set(records.flatMap((row) => (row.classId ? [] : [row.studentId]))),
  ];

  // Resolve only this page's identities & annotations. Relation-free records survive deleted accounts/classes.
  const [students, classes, quizzes, enrollments, annotationsByTarget] =
    await Promise.all([
      records.length > 0
        ? prisma.student.findMany({
            where: {
              id: { in: [...new Set(records.map((row) => row.studentId))] },
            },
            select: {
              id: true,
              user: {
                select: { firstName: true, lastName: true, email: true },
              },
            },
          })
        : Promise.resolve([]),
      records.length > 0
        ? prisma.class.findMany({
            where: {
              id: {
                in: [
                  ...new Set(
                    records.flatMap((row) =>
                      row.classId ? [row.classId] : [],
                    ),
                  ),
                ],
              },
            },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      records.length > 0
        ? prisma.quiz.findMany({
            where: {
              id: {
                in: [
                  ...new Set(
                    records.flatMap((row) => (row.quizId ? [row.quizId] : [])),
                  ),
                ],
              },
            },
            select: { id: true, name: true },
          })
        : Promise.resolve([]),
      unassignedStudentIds.length > 0
        ? prisma.classEnrollment.findMany({
            where: { studentId: { in: unassignedStudentIds } },
            orderBy: { joinedAt: "asc" },
            select: { studentId: true, class: { select: { name: true } } },
          })
        : Promise.resolve([]),
      loadAnnotationsForTargets(
        annotationTargetType,
        records.map((row) => row.annotationTargetId),
      ),
    ]);

  const studentNames = new Map(
    students.map((student) => [student.id, student.user]),
  );
  const classNames = new Map(classes.map((cls) => [cls.id, cls.name]));
  const quizNames = new Map(quizzes.map((quiz) => [quiz.id, quiz.name]));
  const enrolledIn = new Map<string, string[]>();
  for (const { studentId: id, class: cls } of enrollments) {
    enrolledIn.set(id, [...(enrolledIn.get(id) ?? []), cls.name]);
  }

  return {
    kind,
    q,
    page,
    total,
    studentId,
    classId,
    tagIds,
    tagMatch,
    hasDescription,
    tags: tags as ResearchTagFilterOption[],
    records: records.map(({ attemptId, surface, subtitle, ...row }) => {
      const student = studentNames.get(row.studentId);
      const quizName = row.quizId
        ? (quizNames.get(row.quizId) ?? "Deleted quiz")
        : "—";
      const unassigned = row.classId
        ? null
        : unassignedClassLabel({ surface, attemptId });
      const currentClasses = enrolledIn.get(row.studentId);
      const annotation: ResearchAnnotationSummary =
        annotationsByTarget.get(row.annotationTargetId) ??
        emptyAnnotationSummary();
      return {
        ...row,
        annotationTargetType,
        annotation,
        studentName: student
          ? `${student.firstName} ${student.lastName}`
          : row.studentName || "Deleted student",
        studentEmail: student?.email ?? row.studentId,
        className:
          row.className ||
          (row.classId
            ? classNames.get(row.classId) || "Deleted class"
            : unassigned!.label),
        classNote: unassigned
          ? [
              unassigned.note,
              currentClasses
                ? `Student's classes: ${currentClasses.join(", ")}`
                : "Student is not enrolled in any class",
            ]
              .filter(Boolean)
              .join(". ")
          : null,
        classHref:
          row.classId && classNames.has(row.classId)
            ? `/admin/classes/${row.classId}/stats`
            : null,
        quizName,
        subtitle:
          subtitle && row.quizId ? `${subtitle} after ${quizName}` : subtitle,
      };
    }),
  };
}
