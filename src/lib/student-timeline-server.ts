import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getActiveConsentVersion } from "@/lib/consent";
import { allClassesResearchExcluded } from "@/lib/research-exclusion";
import { getStudentKnowledgeProfile } from "@/lib/knowledge-tracing";
import { formatDurationMs } from "@/lib/simulation-stats";
import {
  simulationSurfaceLabel,
  simulationViewportLabel,
} from "@/lib/simulation-telemetry";
import { resourceSurfaceLabel } from "@/lib/resource-telemetry";
import { parseAreas } from "@/lib/session-recording-server";
import { formatOffset } from "@/lib/session-recording";
import {
  emptyAnnotationSummary,
  normalizeTagKey,
  type ResearchTagFilterOption,
} from "@/lib/research-annotations";
import {
  listResearchTagsWithCounts,
  loadAnnotationsForTargets,
  loadSingleAnnotation,
} from "@/lib/research-annotations-server";
import {
  emptyCategoryCounts,
  emptyFeatureCounts,
  encodeTimelineCursor,
  isSingleQuestionPracticeName,
  matchEventToRecording,
  normalizeStudyCodeQuery,
  normalizeUgaIdQuery,
  REPLAY_CORRELATION_TOLERANCE_MS,
  sanitizeReplayEntryPath,
  STUDENT_FEATURES,
  TIMELINE_CATEGORIES,
  type LazyEventDetailPayload,
  type RecordingWindow,
  type StudentDirectoryClassOption,
  type StudentDirectoryItem,
  type StudentDirectoryParams,
  type StudentDirectoryQuizOption,
  type StudentDirectoryResponse,
  type StudentFeatureCounts,
  type StudentFeatureKey,
  type StudentTimelineEvent,
  type StudentTimelinePageResponse,
  type StudentTimelineParams,
  type StudentTimelineProfile,
  type StudentTimelineQuizOption,
  type TimelineCategory,
  type TimelineSource,
} from "@/lib/student-timeline";

// ─── SQLite helpers ──────────────────────────────────────────────────────────

/**
 * Normalizes a SQLite DateTime column to integer epoch milliseconds whether
 * stored as Prisma 7 ISO-8601 text or legacy numeric milliseconds.
 * Only ever called with compile-time literal column references.
 */
function epochMsSql(columnRef: string): Prisma.Sql {
  return Prisma.raw(
    `CAST(ROUND(CASE WHEN typeof(${columnRef}) IN ('integer', 'real') THEN ${columnRef} ELSE unixepoch(${columnRef}, 'subsec') * 1000.0 END) AS INTEGER)`,
  );
}

const SINGLE_Q_PRACTICE_SQL = Prisma.raw(
  `(qpa.quizAttemptId IS NULL AND (qpa.versionName LIKE '% (Coach practice)' OR qpa.versionName LIKE '% (Study assistant practice)'))`,
);

/**
 * Deterministic scalar lookup for the latest linked QuizPracticeAttempt's quizId.
 * Because QuizPracticeAttempt.quizAttemptId is not unique, joining it directly
 * would multiply QuizAttempt rows and break counts and keyset pagination.
 */
const LINKED_PRACTICE_QUIZ_ID_SQL = Prisma.sql`(
  SELECT qpa_l.quizId
  FROM "QuizPracticeAttempt" qpa_l
  WHERE qpa_l.quizAttemptId = qa.id
    AND qpa_l.studentId = qa.studentId
  ORDER BY ${epochMsSql("qpa_l.startedAt")} DESC, qpa_l.id DESC
  LIMIT 1
)`;

type NormalizedConsentRow = {
  id: string;
  userId: string;
  formVersionId: string;
  decision: string;
  interviewRecordingChoice: string | null;
  ugaId: string | null;
  signedAtMs: number;
};

/**
 * Loads student ConsentRecord rows ordered by normalized epoch-ms timestamp so
 * legacy numeric timestamps and Prisma 7 ISO-8601 strings always sort together
 * identically between SQL filters and application display.
 */
async function loadNormalizedStudentConsents(
  userIds: string[],
): Promise<NormalizedConsentRow[]> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return [];
  const uIdsSql = Prisma.join(unique.map((id) => Prisma.sql`${id}`));
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      userId: string;
      formVersionId: string;
      decision: string;
      interviewRecordingChoice: string | null;
      ugaId: string | null;
      signedAtMs: number | bigint;
    }>
  >(Prisma.sql`
    SELECT
      cr.id AS id,
      cr.userId AS userId,
      cr.formVersionId AS formVersionId,
      cr.decision AS decision,
      cr.interviewRecordingChoice AS interviewRecordingChoice,
      cr.ugaId AS ugaId,
      ${epochMsSql("cr.signedAt")} AS signedAtMs
    FROM "ConsentRecord" cr
    WHERE cr.userId IN (${uIdsSql})
      AND cr.role = 'STUDENT'
    ORDER BY ${epochMsSql("cr.signedAt")} DESC, cr.id DESC
  `);
  return rows.map((r) => ({ ...r, signedAtMs: Number(r.signedAtMs) }));
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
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

// ─── Shared batched 811 ID resolver ──────────────────────────────────────────

type ResolvedUgaId = {
  ugaId: string | null;
  ambiguous: boolean;
};

/**
 * Enrollment-verified batched UGA 811 ID lookup. Checks ClassStudentList rows
 * strictly within each student's enrolled classes (matching lowercased email,
 * falling back to full name only when unique), flags conflicting values as
 * ambiguous, and falls back strictly to that user's own ConsentRecord.ugaId.
 */
async function resolveBatchStudentUgaIds(
  students: Array<{
    studentId: string;
    userId: string;
    email: string;
    firstName: string;
    lastName: string;
    classIds: string[];
  }>,
): Promise<Map<string, ResolvedUgaId>> {
  const result = new Map<string, ResolvedUgaId>();
  if (students.length === 0) return result;

  const allClassIds = [...new Set(students.flatMap((s) => s.classIds))];
  const userIds = [...new Set(students.map((s) => s.userId))];

  const [rosterRows, consentRows] = await Promise.all([
    allClassIds.length > 0
      ? prisma.classStudentList.findMany({
          where: { classId: { in: allClassIds } },
          select: {
            classId: true,
            orgDefinedId: true,
            email: true,
            firstName: true,
            lastName: true,
          },
        })
      : Promise.resolve([]),
    loadNormalizedStudentConsents(userIds),
  ]);

  const rosterByClass = new Map<string, typeof rosterRows>();
  for (const row of rosterRows) {
    const list = rosterByClass.get(row.classId) ?? [];
    list.push(row);
    rosterByClass.set(row.classId, list);
  }

  const consentUgaByUser = new Map<string, string>();
  for (const row of consentRows) {
    if (row.userId && row.ugaId && !consentUgaByUser.has(row.userId)) {
      consentUgaByUser.set(row.userId, row.ugaId);
    }
  }

  for (const stu of students) {
    const emailLower = stu.email.trim().toLowerCase();
    const firstLower = stu.firstName.trim().toLowerCase();
    const lastLower = stu.lastName.trim().toLowerCase();

    const emailMatches = new Set<string>();
    const nameMatches = new Set<string>();

    for (const cid of stu.classIds) {
      for (const row of rosterByClass.get(cid) ?? []) {
        const idVal = row.orgDefinedId.trim();
        if (!idVal) continue;
        const rowEmail = row.email?.trim().toLowerCase() ?? "";
        if (rowEmail) {
          if (rowEmail === emailLower) {
            emailMatches.add(idVal);
          }
        } else if (
          row.firstName.trim().toLowerCase() === firstLower &&
          row.lastName.trim().toLowerCase() === lastLower
        ) {
          nameMatches.add(idVal);
        }
      }
    }

    if (emailMatches.size === 1) {
      result.set(stu.studentId, {
        ugaId: [...emailMatches][0],
        ambiguous: false,
      });
    } else if (emailMatches.size > 1) {
      result.set(stu.studentId, { ugaId: null, ambiguous: true });
    } else if (nameMatches.size === 1) {
      result.set(stu.studentId, {
        ugaId: [...nameMatches][0],
        ambiguous: false,
      });
    } else if (nameMatches.size > 1) {
      result.set(stu.studentId, { ugaId: null, ambiguous: true });
    } else {
      const fromConsent = consentUgaByUser.get(stu.userId) ?? null;
      result.set(stu.studentId, { ugaId: fromConsent, ambiguous: false });
    }
  }

  return result;
}

// ─── Feature existence SQL predicates for directory filtering ────────────────

function featureExistsSql(feature: StudentFeatureKey): Prisma.Sql {
  switch (feature) {
    case "quiz_completed":
      return Prisma.sql`(
        EXISTS (
          SELECT 1 FROM "QuizAttempt" qa
          LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
          WHERE qa.studentId = s.id
            AND (qa.completedAt IS NOT NULL OR er.completedAt IS NOT NULL)
            AND qa.practiceVersionId IS NULL
            AND er.practiceVersionName IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM "ExamResult" er
          WHERE er.studentId = s.id
            AND er.practiceVersionName IS NULL
            AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId)
        )
      )`;
    case "quiz_in_progress":
      return Prisma.sql`(
        EXISTS (
          SELECT 1 FROM "QuizAttempt" qa
          LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
          WHERE qa.studentId = s.id
            AND qa.completedAt IS NULL
            AND er.completedAt IS NULL
        )
        OR EXISTS (
          SELECT 1 FROM "QuizPracticeAttempt" qpa
          WHERE qpa.studentId = s.id
            AND qpa.completedAt IS NULL
            AND (
              qpa.quizAttemptId IS NULL
              OR (
                NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = qpa.quizAttemptId)
                AND NOT EXISTS (SELECT 1 FROM "ExamResult" er WHERE er.quizAttemptId = qpa.quizAttemptId)
              )
            )
        )
      )`;
    case "quiz_alternative":
      return Prisma.sql`(
        EXISTS (
          SELECT 1 FROM "QuizAttempt" qa
          LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
          WHERE qa.studentId = s.id
            AND (qa.practiceVersionId IS NOT NULL OR er.practiceVersionName IS NOT NULL)
        )
        OR EXISTS (
          SELECT 1 FROM "ExamResult" er
          WHERE er.studentId = s.id
            AND er.practiceVersionName IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId)
        )
        OR EXISTS (
          SELECT 1 FROM "QuizPracticeAttempt" qpa
          WHERE qpa.studentId = s.id
            AND (
              qpa.quizAttemptId IS NULL
              OR (
                NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = qpa.quizAttemptId)
                AND NOT EXISTS (SELECT 1 FROM "ExamResult" er WHERE er.quizAttemptId = qpa.quizAttemptId)
              )
            )
        )
      )`;
    case "simulation":
      return Prisma.sql`EXISTS (SELECT 1 FROM "SimulationSession" ss WHERE ss.studentId = s.id)`;
    case "material":
      return Prisma.sql`EXISTS (SELECT 1 FROM "LearningResourceSession" lrs WHERE lrs.studentId = s.id)`;
    case "replay":
      return Prisma.sql`EXISTS (SELECT 1 FROM "SessionRecording" sr WHERE sr.studentId = s.id)`;
    case "coach":
      return Prisma.sql`(
        EXISTS (SELECT 1 FROM "WrongAnswerCoachSession" wc WHERE wc.studentId = s.id)
        OR EXISTS (
          SELECT 1 FROM "AssistantConversation" ac
          WHERE ac.userId = u.id AND ac.audience = 'student'
            AND ac.coachResultId IS NOT NULL AND ac.messageCount > 0
        )
      )`;
    case "assistant":
      return Prisma.sql`EXISTS (
        SELECT 1 FROM "AssistantConversation" ac
        WHERE ac.userId = u.id AND ac.audience = 'student'
          AND ac.coachResultId IS NULL AND ac.messageCount > 0
      )`;
    case "feedback":
      return Prisma.sql`EXISTS (
        SELECT 1 FROM "ContentFeedback" cf
        WHERE cf.authorUserId = u.id AND cf.audience = 'STUDENT'
      )`;
    case "survey":
      return Prisma.sql`(
        EXISTS (SELECT 1 FROM "SurveyResponse" sv WHERE sv.userId = u.id AND sv.role = 'STUDENT')
        OR EXISTS (
          SELECT 1 FROM "SurveyInvite" si
          INNER JOIN "SurveyResponse" sv ON sv.id = si.responseId
          WHERE si.userId = u.id AND sv.role = 'STUDENT'
        )
      )`;
  }
}

/**
 * Canonical quiz participation predicate (excludes single-question
 * coach/assistant practice so students aren't falsely marked as having taken
 * an assigned quiz they never started).
 */
function participatedQuizSql(
  quizIds: readonly string[],
  match: "any" | "all",
): Prisma.Sql {
  const idList = Prisma.join(quizIds.map((id) => Prisma.sql`${id}`));
  const participationSelect = Prisma.sql`
    SELECT COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) AS qid
    FROM "QuizAttempt" qa
    LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
    WHERE qa.studentId = s.id
      AND COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) IN (${idList})
    UNION
    SELECT er.subtopicId AS qid
    FROM "ExamResult" er
    WHERE er.studentId = s.id
      AND er.subtopicId IN (${idList})
    UNION
    SELECT qpa.quizId AS qid
    FROM "QuizPracticeAttempt" qpa
    WHERE qpa.studentId = s.id
      AND qpa.quizId IN (${idList})
      AND NOT ${SINGLE_Q_PRACTICE_SQL}
  `;

  if (match === "all" && quizIds.length > 1) {
    return Prisma.sql`(SELECT COUNT(DISTINCT qid) FROM (${participationSelect})) = ${quizIds.length}`;
  }
  return Prisma.sql`EXISTS (${participationSelect})`;
}

// ─── Unified lastActiveMs SQL expression ─────────────────────────────────────

const LAST_ACTIVE_SQL = Prisma.sql`
  NULLIF(
    MAX(
      COALESCE((SELECT MAX(${epochMsSql("er.completedAt")}) FROM "ExamResult" er WHERE er.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("qa.startedAt")}) FROM "QuizAttempt" qa WHERE qa.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("COALESCE(qpa.completedAt, qpa.startedAt)")}) FROM "QuizPracticeAttempt" qpa WHERE qpa.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("ss.startedAt")}) FROM "SimulationSession" ss WHERE ss.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("lrs.openedAt")}) FROM "LearningResourceSession" lrs WHERE lrs.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("sr.lastEventAt")}) FROM "SessionRecording" sr WHERE sr.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("wc.lastActivityAt")}) FROM "WrongAnswerCoachSession" wc WHERE wc.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("ac.lastMessageAt")}) FROM "AssistantConversation" ac WHERE ac.userId = u.id AND ac.audience = 'student' AND ac.messageCount > 0), 0),
      COALESCE((SELECT MAX(${epochMsSql("cf.updatedAt")}) FROM "ContentFeedback" cf WHERE cf.authorUserId = u.id AND cf.audience = 'STUDENT'), 0),
      COALESCE((SELECT MAX(${epochMsSql("sv.submittedAt")}) FROM "SurveyResponse" sv WHERE sv.userId = u.id AND sv.role = 'STUDENT'), 0),
      COALESCE((SELECT MAX(${epochMsSql("sv.submittedAt")}) FROM "SurveyInvite" si INNER JOIN "SurveyResponse" sv ON sv.id = si.responseId WHERE si.userId = u.id AND sv.role = 'STUDENT'), 0),
      COALESCE((SELECT MAX(${epochMsSql("cr.signedAt")}) FROM "ConsentRecord" cr WHERE cr.userId = u.id AND cr.role = 'STUDENT'), 0),
      COALESCE((SELECT MAX(${epochMsSql("ce.joinedAt")}) FROM "ClassEnrollment" ce WHERE ce.studentId = s.id), 0),
      COALESCE((SELECT MAX(${epochMsSql("m.createdAt")}) FROM "Message" m WHERE m.senderUserId = u.id AND m.direction = 'STUDENT_TO_TEACHER'), 0)
    ),
    0
  )
`;

// ─── Student Directory Query ─────────────────────────────────────────────────

export async function getAdminStudentDirectory(
  params: StudentDirectoryParams,
): Promise<StudentDirectoryResponse> {
  const activeForm = await getActiveConsentVersion("STUDENT");
  const activeFormId = activeForm?.id ?? null;

  const conditions: Prisma.Sql[] = [Prisma.sql`u.role = 'STUDENT'`];

  if (params.classId) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "ClassEnrollment" ce WHERE ce.studentId = s.id AND ce.classId = ${params.classId})`,
    );
  }

  if (params.excludePromptExempt) {
    conditions.push(Prisma.sql`NOT (
      EXISTS (SELECT 1 FROM "ClassEnrollment" ce WHERE ce.studentId = s.id)
      AND NOT EXISTS (
        SELECT 1 FROM "ClassEnrollment" ce
        INNER JOIN "Class" c ON c.id = ce.classId
        WHERE ce.studentId = s.id AND c.researchExcluded = 0
      )
    )`);
  }

  if (params.q) {
    const pattern = likePattern(params.q);
    const normalizedDescPattern = likePattern(
      params.q.normalize("NFC").toLowerCase(),
    );
    const normalizedTagPattern = likePattern(normalizeTagKey(params.q));
    conditions.push(Prisma.sql`(
      u.firstName LIKE ${pattern} ESCAPE '\\'
      OR u.lastName LIKE ${pattern} ESCAPE '\\'
      OR (u.firstName || ' ' || u.lastName) LIKE ${pattern} ESCAPE '\\'
      OR u.email LIKE ${pattern} ESCAPE '\\'
      OR u.username LIKE ${pattern} ESCAPE '\\'
      OR EXISTS (
        SELECT 1
        FROM "ResearchAnnotation" ra
        LEFT JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        LEFT JOIN "ResearchTag" rt ON rt.id = rat.tagId
        WHERE ra.targetType = 'STUDENT'
          AND ra.targetId = s.id
          AND (
            ra.descriptionNormalized LIKE ${normalizedDescPattern} ESCAPE '\\'
            OR rt.normalizedName LIKE ${normalizedTagPattern} ESCAPE '\\'
          )
      )
    )`);
  }

  if (params.quizIds.length > 0) {
    conditions.push(participatedQuizSql(params.quizIds, params.quizMatch));
  }

  if (params.features.length > 0) {
    const featureClauses = params.features.map(featureExistsSql);
    const joiner = params.featureMatch === "all" ? " AND " : " OR ";
    conditions.push(Prisma.sql`(${Prisma.join(featureClauses, joiner)})`);
  }

  if (params.tagIds.length > 0) {
    const tagIdSql = Prisma.join(params.tagIds.map((id) => Prisma.sql`${id}`));
    if (params.tagMatch === "all" && params.tagIds.length > 1) {
      conditions.push(Prisma.sql`(
        SELECT COUNT(DISTINCT rat.tagId)
        FROM "ResearchAnnotation" ra
        INNER JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        WHERE ra.targetType = 'STUDENT'
          AND ra.targetId = s.id
          AND rat.tagId IN (${tagIdSql})
      ) = ${params.tagIds.length}`);
    } else {
      conditions.push(Prisma.sql`EXISTS (
        SELECT 1
        FROM "ResearchAnnotation" ra
        INNER JOIN "ResearchAnnotationTag" rat ON rat.annotationId = ra.id
        WHERE ra.targetType = 'STUDENT'
          AND ra.targetId = s.id
          AND rat.tagId IN (${tagIdSql})
      )`);
    }
  }

  if (params.hasDescription) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1
      FROM "ResearchAnnotation" ra
      WHERE ra.targetType = 'STUDENT'
        AND ra.targetId = s.id
        AND ra.description <> ''
    )`);
  }

  if (params.consent !== "all") {
    if (!activeFormId) {
      if (params.consent !== "NONE") {
        conditions.push(Prisma.sql`1 = 0`);
      }
    } else if (params.consent === "NONE") {
      conditions.push(Prisma.sql`NOT EXISTS (
        SELECT 1 FROM "ConsentRecord" cr
        WHERE cr.userId = u.id AND cr.formVersionId = ${activeFormId}
      )`);
    } else {
      conditions.push(Prisma.sql`(
        SELECT cr.decision FROM "ConsentRecord" cr
        WHERE cr.userId = u.id AND cr.formVersionId = ${activeFormId}
        ORDER BY ${epochMsSql("cr.signedAt")} DESC, cr.id DESC
        LIMIT 1
      ) = ${params.consent}`);
    }
  }

  const whereSql = Prisma.join(conditions, " AND ");

  const sortExprSql = (() => {
    switch (params.sort) {
      case "name":
        return Prisma.sql`LOWER(u.lastName) ASC, LOWER(u.firstName) ASC, s.id ASC`;
      case "quizzes":
        return Prisma.sql`(
          (SELECT COUNT(*) FROM "QuizAttempt" qa WHERE qa.studentId = s.id)
          + (SELECT COUNT(*) FROM "ExamResult" er WHERE er.studentId = s.id AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId))
        ) DESC, lastActiveMs DESC, s.id ASC`;
      case "replays":
        return Prisma.sql`(SELECT COUNT(*) FROM "SessionRecording" sr WHERE sr.studentId = s.id) DESC, lastActiveMs DESC, s.id ASC`;
      case "simulations":
        return Prisma.sql`(SELECT COUNT(*) FROM "SimulationSession" ss WHERE ss.studentId = s.id) DESC, lastActiveMs DESC, s.id ASC`;
      case "materials":
        return Prisma.sql`(SELECT COUNT(*) FROM "LearningResourceSession" lrs WHERE lrs.studentId = s.id) DESC, lastActiveMs DESC, s.id ASC`;
      case "lastActive":
      default:
        return Prisma.sql`COALESCE(lastActiveMs, 0) DESC, LOWER(u.lastName) ASC, s.id ASC`;
    }
  })();

  const offset = (params.page - 1) * params.pageSize;

  const [countRows, pageRows, filterMeta] = await Promise.all([
    prisma.$queryRaw<Array<{ total: number | bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total
      FROM "Student" s
      INNER JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
    `),
    prisma.$queryRaw<
      Array<{
        studentId: string;
        userId: string;
        firstName: string;
        lastName: string;
        email: string;
        username: string;
        lastActiveMs: number | bigint | null;
      }>
    >(Prisma.sql`
      SELECT
        s.id AS studentId,
        u.id AS userId,
        u.firstName AS firstName,
        u.lastName AS lastName,
        u.email AS email,
        u.username AS username,
        ${LAST_ACTIVE_SQL} AS lastActiveMs
      FROM "Student" s
      INNER JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
      ORDER BY ${sortExprSql}
      LIMIT ${params.pageSize} OFFSET ${offset}
    `),
    loadDirectoryFilterOptions(),
  ]);

  const total = Number(countRows[0]?.total ?? 0);
  const pageStudentIds = pageRows.map((r) => r.studentId);
  const pageUserIds = pageRows.map((r) => r.userId);

  const items =
    pageStudentIds.length > 0
      ? await enrichDirectoryPage(
          pageRows,
          pageStudentIds,
          pageUserIds,
          activeFormId,
          filterMeta.quizMap,
        )
      : [];

  return {
    params,
    total,
    page: params.page,
    pageSize: params.pageSize,
    items,
    filters: {
      classes: filterMeta.classes,
      quizzes: filterMeta.quizzes,
      tags: filterMeta.tags,
    },
  };
}

export type StudentIdentifierLookupResult =
  | {
      status: "found";
      studentId: string;
      name: string;
      email: string;
      matchedBy: "study_code" | "uga_id";
    }
  | { status: "ambiguous" }
  | { status: "not_found" };

/** Fast lookup of a student by exact UGA 811 ID or Study Code without leaking PII into URLs. */
export async function findStudentByIdentifier(
  rawIdentifier: string,
): Promise<StudentIdentifierLookupResult> {
  const trimmed = rawIdentifier.trim();
  if (!trimmed || trimmed.length > 64) return { status: "not_found" };

  const studyCode = normalizeStudyCodeQuery(trimmed);
  const byCode = await prisma.studentStudyCode.findUnique({
    where: { studyCode },
    select: { userId: true },
  });
  if (byCode) {
    const stu = await prisma.student.findUnique({
      where: { userId: byCode.userId },
      select: {
        id: true,
        user: { select: { firstName: true, lastName: true, email: true } },
      },
    });
    if (stu) {
      return {
        status: "found",
        studentId: stu.id,
        name: `${stu.user.firstName} ${stu.user.lastName}`.trim(),
        email: stu.user.email,
        matchedBy: "study_code",
      };
    }
  }

  const ugaId = normalizeUgaIdQuery(trimmed);
  if (!/^\d{5,15}$/.test(ugaId)) return { status: "not_found" };

  const [consentMatches, rosterRows] = await Promise.all([
    prisma.consentRecord.findMany({
      where: { ugaId, role: "STUDENT", userId: { not: null } },
      select: { userId: true },
      distinct: ["userId"],
    }),
    prisma.classStudentList.findMany({
      where: { orgDefinedId: ugaId },
      select: { classId: true, email: true, firstName: true, lastName: true },
    }),
  ]);

  const matchedStudents = new Map<
    string,
    { studentId: string; name: string; email: string }
  >();

  const consentUserIds = consentMatches.flatMap((c) =>
    c.userId ? [c.userId] : [],
  );
  const rosterClassIds = [...new Set(rosterRows.map((r) => r.classId))];

  const [consentStudents, rosterEnrollments] = await Promise.all([
    consentUserIds.length > 0
      ? prisma.student.findMany({
          where: { userId: { in: consentUserIds } },
          select: {
            id: true,
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        })
      : Promise.resolve([]),
    rosterClassIds.length > 0
      ? prisma.classEnrollment.findMany({
          where: { classId: { in: rosterClassIds } },
          select: {
            classId: true,
            student: {
              select: {
                id: true,
                user: {
                  select: { firstName: true, lastName: true, email: true },
                },
              },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  for (const stu of consentStudents) {
    matchedStudents.set(stu.id, {
      studentId: stu.id,
      name: `${stu.user.firstName} ${stu.user.lastName}`.trim(),
      email: stu.user.email,
    });
  }

  const enrollmentsByClass = new Map<string, typeof rosterEnrollments>();
  for (const enr of rosterEnrollments) {
    const list = enrollmentsByClass.get(enr.classId) ?? [];
    list.push(enr);
    enrollmentsByClass.set(enr.classId, list);
  }

  for (const row of rosterRows) {
    const rowEmail = row.email?.trim().toLowerCase() ?? "";
    const rowFirst = row.firstName.trim().toLowerCase();
    const rowLast = row.lastName.trim().toLowerCase();
    for (const enr of enrollmentsByClass.get(row.classId) ?? []) {
      const stu = enr.student;
      const matched = rowEmail
        ? stu.user.email.trim().toLowerCase() === rowEmail
        : stu.user.firstName.trim().toLowerCase() === rowFirst &&
          stu.user.lastName.trim().toLowerCase() === rowLast;
      if (matched) {
        matchedStudents.set(stu.id, {
          studentId: stu.id,
          name: `${stu.user.firstName} ${stu.user.lastName}`.trim(),
          email: stu.user.email,
        });
      }
    }
  }

  if (matchedStudents.size === 0) return { status: "not_found" };
  if (matchedStudents.size > 1) return { status: "ambiguous" };

  const [only] = matchedStudents.values();
  return {
    status: "found",
    studentId: only.studentId,
    name: only.name,
    email: only.email,
    matchedBy: "uga_id",
  };
}

async function loadDirectoryFilterOptions(): Promise<{
  classes: StudentDirectoryClassOption[];
  quizzes: StudentDirectoryQuizOption[];
  tags: ResearchTagFilterOption[];
  quizMap: Map<string, { name: string; deleted: boolean }>;
}> {
  const [classes, liveQuizzes, participationRows, tags] = await Promise.all([
    prisma.class.findMany({
      orderBy: [{ name: "asc" }],
      select: {
        id: true,
        name: true,
        disabledAt: true,
        researchExcluded: true,
      },
    }),
    prisma.quiz.findMany({
      select: {
        id: true,
        name: true,
        teacher: {
          select: { user: { select: { firstName: true, lastName: true } } },
        },
        classQuizzes: {
          select: { class: { select: { name: true } } },
          take: 3,
        },
      },
      orderBy: [{ name: "asc" }],
    }),
    prisma.$queryRaw<
      Array<{
        quizId: string;
        quizName: string | null;
        participantCount: number | bigint;
      }>
    >(Prisma.sql`
      SELECT qid AS quizId, MAX(qname) AS quizName, COUNT(DISTINCT studentId) AS participantCount
      FROM (
        SELECT COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) AS qid, er.subtopicName AS qname, qa.studentId AS studentId
        FROM "QuizAttempt" qa
        LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
        WHERE COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) IS NOT NULL
        UNION ALL
        SELECT er.subtopicId AS qid, er.subtopicName AS qname, er.studentId AS studentId
        FROM "ExamResult" er
        UNION ALL
        SELECT qpa.quizId AS qid, NULL AS qname, qpa.studentId AS studentId
        FROM "QuizPracticeAttempt" qpa
        WHERE NOT ${SINGLE_Q_PRACTICE_SQL}
      )
      GROUP BY qid
    `),
    listResearchTagsWithCounts("STUDENT"),
  ]);

  const participantsByQuiz = new Map<
    string,
    { count: number; snapshotName: string | null }
  >();
  for (const row of participationRows) {
    participantsByQuiz.set(row.quizId, {
      count: Number(row.participantCount),
      snapshotName: row.quizName,
    });
  }

  const nameFrequency = new Map<string, number>();
  for (const q of liveQuizzes) {
    nameFrequency.set(q.name, (nameFrequency.get(q.name) ?? 0) + 1);
  }

  const quizMap = new Map<string, { name: string; deleted: boolean }>();
  const quizzes: StudentDirectoryQuizOption[] = [];

  for (const q of liveQuizzes) {
    quizMap.set(q.id, { name: q.name, deleted: false });
    const dup = (nameFrequency.get(q.name) ?? 0) > 1;
    const classLabels = q.classQuizzes.map((cq) => cq.class.name);
    const teacherLabel = q.teacher
      ? `${q.teacher.user.firstName} ${q.teacher.user.lastName}`.trim()
      : "Global pool";
    const context =
      classLabels.length > 0
        ? classLabels.join(", ")
        : dup
          ? teacherLabel
          : null;
    quizzes.push({
      id: q.id,
      name: q.name,
      context,
      deleted: false,
      participantCount: participantsByQuiz.get(q.id)?.count ?? 0,
    });
  }

  for (const [quizId, info] of participantsByQuiz) {
    if (quizMap.has(quizId)) continue;
    const label = info.snapshotName || "Deleted quiz";
    quizMap.set(quizId, { name: label, deleted: true });
    quizzes.push({
      id: quizId,
      name: label,
      context: "Removed quiz",
      deleted: true,
      participantCount: info.count,
    });
  }

  quizzes.sort(
    (a, b) =>
      b.participantCount - a.participantCount || a.name.localeCompare(b.name),
  );

  return {
    classes: classes.map((c) => ({
      id: c.id,
      name: c.name,
      disabled: Boolean(c.disabledAt),
      researchExcluded: c.researchExcluded,
    })),
    quizzes,
    tags,
    quizMap,
  };
}

async function enrichDirectoryPage(
  pageRows: Array<{
    studentId: string;
    userId: string;
    firstName: string;
    lastName: string;
    email: string;
    username: string;
    lastActiveMs: number | bigint | null;
  }>,
  studentIds: string[],
  userIds: string[],
  activeFormId: string | null,
  quizMap: Map<string, { name: string; deleted: boolean }>,
): Promise<StudentDirectoryItem[]> {
  const sIdsSql = Prisma.join(studentIds.map((id) => Prisma.sql`${id}`));
  const uIdsSql = Prisma.join(userIds.map((id) => Prisma.sql`${id}`));

  const [
    enrollments,
    studyCodes,
    consentRecords,
    quizRuns,
    simCounts,
    matCounts,
    recCounts,
    diagCoachCounts,
    convCounts,
    feedbackCounts,
    surveyCounts,
    annotationsByStudent,
  ] = await Promise.all([
    prisma.classEnrollment.findMany({
      where: { studentId: { in: studentIds } },
      orderBy: { joinedAt: "asc" },
      select: {
        studentId: true,
        class: {
          select: {
            id: true,
            name: true,
            disabledAt: true,
            researchExcluded: true,
          },
        },
      },
    }),
    prisma.studentStudyCode.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, studyCode: true },
    }),
    loadNormalizedStudentConsents(userIds),
    prisma.$queryRaw<
      Array<{
        studentId: string;
        quizId: string | null;
        isAlternative: number;
        isCompleted: number;
        isSingleQ: number;
      }>
    >(Prisma.sql`
      SELECT
        qa.studentId AS studentId,
        COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) AS quizId,
        CASE WHEN qa.practiceVersionId IS NOT NULL OR er.practiceVersionName IS NOT NULL THEN 1 ELSE 0 END AS isAlternative,
        CASE WHEN qa.completedAt IS NOT NULL OR er.completedAt IS NOT NULL THEN 1 ELSE 0 END AS isCompleted,
        0 AS isSingleQ
      FROM "QuizAttempt" qa
      LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
      WHERE qa.studentId IN (${sIdsSql})
      UNION ALL
      SELECT
        er.studentId AS studentId,
        er.subtopicId AS quizId,
        CASE WHEN er.practiceVersionName IS NOT NULL THEN 1 ELSE 0 END AS isAlternative,
        1 AS isCompleted,
        0 AS isSingleQ
      FROM "ExamResult" er
      WHERE er.studentId IN (${sIdsSql})
        AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId)
      UNION ALL
      SELECT
        qpa.studentId AS studentId,
        qpa.quizId AS quizId,
        1 AS isAlternative,
        CASE WHEN qpa.completedAt IS NOT NULL THEN 1 ELSE 0 END AS isCompleted,
        CASE WHEN ${SINGLE_Q_PRACTICE_SQL} THEN 1 ELSE 0 END AS isSingleQ
      FROM "QuizPracticeAttempt" qpa
      WHERE qpa.studentId IN (${sIdsSql})
        AND (
          qpa.quizAttemptId IS NULL
          OR (
            NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = qpa.quizAttemptId)
            AND NOT EXISTS (SELECT 1 FROM "ExamResult" er WHERE er.quizAttemptId = qpa.quizAttemptId)
          )
        )
    `),
    prisma.simulationSession.groupBy({
      by: ["studentId"],
      where: { studentId: { in: studentIds } },
      _count: { _all: true },
    }),
    prisma.learningResourceSession.groupBy({
      by: ["studentId"],
      where: { studentId: { in: studentIds } },
      _count: { _all: true },
    }),
    prisma.sessionRecording.groupBy({
      by: ["studentId"],
      where: { studentId: { in: studentIds } },
      _count: { _all: true },
    }),
    prisma.wrongAnswerCoachSession.groupBy({
      by: ["studentId"],
      where: { studentId: { in: studentIds } },
      _count: { _all: true },
    }),
    prisma.$queryRaw<
      Array<{ userId: string; isCoach: number; cnt: number | bigint }>
    >(Prisma.sql`
      SELECT
        ac.userId AS userId,
        CASE WHEN ac.coachResultId IS NOT NULL THEN 1 ELSE 0 END AS isCoach,
        COUNT(*) AS cnt
      FROM "AssistantConversation" ac
      WHERE ac.userId IN (${uIdsSql})
        AND ac.audience = 'student'
        AND ac.messageCount > 0
      GROUP BY ac.userId, isCoach
    `),
    prisma.contentFeedback.groupBy({
      by: ["authorUserId"],
      where: { authorUserId: { in: userIds }, audience: "STUDENT" },
      _count: { _all: true },
    }),
    prisma.$queryRaw<
      Array<{ userId: string; cnt: number | bigint }>
    >(Prisma.sql`
      SELECT userId, COUNT(DISTINCT responseId) AS cnt
      FROM (
        SELECT sv.userId AS userId, sv.id AS responseId
        FROM "SurveyResponse" sv
        WHERE sv.userId IN (${uIdsSql}) AND sv.role = 'STUDENT'
        UNION
        SELECT si.userId AS userId, sv.id AS responseId
        FROM "SurveyInvite" si
        INNER JOIN "SurveyResponse" sv ON sv.id = si.responseId
        WHERE si.userId IN (${uIdsSql}) AND sv.role = 'STUDENT'
      )
      GROUP BY userId
    `),
    loadAnnotationsForTargets("STUDENT", studentIds),
  ]);

  const enrollmentsByStudent = new Map<
    string,
    Array<{
      id: string;
      name: string;
      disabled: boolean;
      researchExcluded: boolean;
    }>
  >();
  for (const e of enrollments) {
    const list = enrollmentsByStudent.get(e.studentId) ?? [];
    list.push({
      id: e.class.id,
      name: e.class.name,
      disabled: Boolean(e.class.disabledAt),
      researchExcluded: e.class.researchExcluded,
    });
    enrollmentsByStudent.set(e.studentId, list);
  }

  const ugaByStudent = await resolveBatchStudentUgaIds(
    pageRows.map((row) => ({
      studentId: row.studentId,
      userId: row.userId,
      email: row.email,
      firstName: row.firstName,
      lastName: row.lastName,
      classIds: (enrollmentsByStudent.get(row.studentId) ?? []).map(
        (c) => c.id,
      ),
    })),
  );

  const studyCodeByUser = new Map(
    studyCodes.map((s) => [s.userId, s.studyCode]),
  );

  const activeConsentByUser = new Map<string, "AGREE" | "DECLINE">();
  const anyAgreeByUser = new Set<string>();
  for (const cr of consentRecords) {
    if (!cr.userId) continue;
    if (cr.decision === "AGREE") anyAgreeByUser.add(cr.userId);
    if (
      activeFormId &&
      cr.formVersionId === activeFormId &&
      !activeConsentByUser.has(cr.userId) &&
      (cr.decision === "AGREE" || cr.decision === "DECLINE")
    ) {
      activeConsentByUser.set(cr.userId, cr.decision);
    }
  }

  const countsByStudent = new Map<string, StudentFeatureCounts>();
  const getCounts = (sid: string) => {
    let c = countsByStudent.get(sid);
    if (!c) {
      c = emptyFeatureCounts();
      countsByStudent.set(sid, c);
    }
    return c;
  };

  const quizzesByStudent = new Map<string, Set<string>>();
  for (const run of quizRuns) {
    const counts = getCounts(run.studentId);
    if (run.isCompleted) {
      if (run.isAlternative) counts.quiz_alternative += 1;
      else counts.quiz_completed += 1;
    } else {
      counts.quiz_in_progress += 1;
      if (run.isAlternative) counts.quiz_alternative += 1;
    }
    if (run.quizId && !run.isSingleQ) {
      const set = quizzesByStudent.get(run.studentId) ?? new Set<string>();
      set.add(run.quizId);
      quizzesByStudent.set(run.studentId, set);
    }
  }

  for (const row of simCounts)
    getCounts(row.studentId).simulation = row._count._all;
  for (const row of matCounts)
    getCounts(row.studentId).material = row._count._all;
  for (const row of recCounts)
    getCounts(row.studentId).replay = row._count._all;
  for (const row of diagCoachCounts)
    getCounts(row.studentId).coach += row._count._all;

  const studentByUser = new Map(pageRows.map((r) => [r.userId, r.studentId]));
  for (const row of convCounts) {
    const sid = studentByUser.get(row.userId);
    if (!sid) continue;
    if (row.isCoach) getCounts(sid).coach += Number(row.cnt);
    else getCounts(sid).assistant += Number(row.cnt);
  }
  for (const row of feedbackCounts) {
    const sid = studentByUser.get(row.authorUserId);
    if (sid) getCounts(sid).feedback = row._count._all;
  }
  for (const row of surveyCounts) {
    const sid = studentByUser.get(row.userId);
    if (sid) getCounts(sid).survey = Number(row.cnt);
  }

  return pageRows.map((row) => {
    const classes = enrollmentsByStudent.get(row.studentId) ?? [];
    const uga = ugaByStudent.get(row.studentId) ?? {
      ugaId: null,
      ambiguous: false,
    };
    const consentStatus = activeConsentByUser.get(row.userId) ?? "NONE";
    const quizIds = [...(quizzesByStudent.get(row.studentId) ?? [])];
    const participatedQuizzes = quizIds
      .map((id) => {
        const meta = quizMap.get(id);
        return {
          id,
          name: meta?.name ?? "Deleted quiz",
          deleted: meta?.deleted ?? true,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      studentId: row.studentId,
      userId: row.userId,
      firstName: row.firstName,
      lastName: row.lastName,
      name: `${row.firstName} ${row.lastName}`.trim(),
      email: row.email,
      username: row.username,
      ugaId: uga.ugaId,
      ugaIdAmbiguous: uga.ambiguous,
      studyCode: studyCodeByUser.get(row.userId) ?? null,
      consentStatus,
      consentSupersededAgree:
        consentStatus === "NONE" && anyAgreeByUser.has(row.userId),
      allClassesResearchExcluded: allClassesResearchExcluded(
        "STUDENT",
        classes,
      ),
      classes,
      participatedQuizzes: participatedQuizzes.slice(0, 4),
      participatedQuizCount: participatedQuizzes.length,
      featureCounts: countsByStudent.get(row.studentId) ?? emptyFeatureCounts(),
      lastActiveAt:
        row.lastActiveMs !== null && Number(row.lastActiveMs) > 0
          ? new Date(Number(row.lastActiveMs)).toISOString()
          : null,
      annotation:
        annotationsByStudent.get(row.studentId) ?? emptyAnnotationSummary(),
    };
  });
}

// ─── Student Identity Resolution (Live + Verified Archival Fallback) ─────────

export type ResolvedStudentIdentity = {
  studentId: string;
  userId: string | null;
  isDeletedAccount: boolean;
  name: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  username: string | null;
  createdAt: Date | null;
  classes: Array<{
    id: string;
    name: string;
    joinedAt: Date;
    disabled: boolean;
    researchExcluded: boolean;
  }>;
};

export async function resolveStudentIdentity(
  studentId: string,
): Promise<ResolvedStudentIdentity | null> {
  const live = await prisma.student.findUnique({
    where: { id: studentId },
    select: {
      id: true,
      userId: true,
      user: {
        select: {
          firstName: true,
          lastName: true,
          email: true,
          username: true,
          createdAt: true,
        },
      },
      enrollments: {
        orderBy: { joinedAt: "asc" },
        select: {
          joinedAt: true,
          class: {
            select: {
              id: true,
              name: true,
              disabledAt: true,
              researchExcluded: true,
            },
          },
        },
      },
    },
  });

  if (live) {
    return {
      studentId: live.id,
      userId: live.userId,
      isDeletedAccount: false,
      name: `${live.user.firstName} ${live.user.lastName}`.trim(),
      firstName: live.user.firstName,
      lastName: live.user.lastName,
      email: live.user.email,
      username: live.user.username,
      createdAt: live.user.createdAt,
      classes: live.enrollments.map((e) => ({
        id: e.class.id,
        name: e.class.name,
        joinedAt: e.joinedAt,
        disabled: Boolean(e.class.disabledAt),
        researchExcluded: e.class.researchExcluded,
      })),
    };
  }

  // Verified archival fallback for deleted accounts: check every retained
  // studentId-keyed table. Only recover userId from a verified column
  // (WrongAnswerCoachSession.studentUserId) — never guess from name/email.
  const [er, coach, sim, mat, prac] = await Promise.all([
    prisma.examResult.findFirst({
      where: { studentId },
      orderBy: { completedAt: "desc" },
      select: { id: true, studentName: true },
    }),
    prisma.wrongAnswerCoachSession.findFirst({
      where: { studentId },
      orderBy: { startedAt: "desc" },
      select: { id: true, studentUserId: true },
    }),
    prisma.simulationSession.findFirst({
      where: { studentId },
      select: { id: true },
    }),
    prisma.learningResourceSession.findFirst({
      where: { studentId },
      select: { id: true },
    }),
    prisma.quizPracticeAttempt.findFirst({
      where: { studentId },
      select: { id: true },
    }),
  ]);

  if (!er && !coach && !sim && !mat && !prac) return null;

  return {
    studentId,
    userId: coach?.studentUserId ?? null,
    isDeletedAccount: true,
    name: er?.studentName?.trim() || "Deleted student",
    firstName: null,
    lastName: null,
    email: null,
    username: null,
    createdAt: null,
    classes: [],
  };
}

// ─── Student 360° Header Profile & KPIs ──────────────────────────────────────

export async function getAdminStudentProfile(studentId: string): Promise<{
  profile: StudentTimelineProfile;
  ktProfile: Awaited<ReturnType<typeof getStudentKnowledgeProfile>>;
  identity: ResolvedStudentIdentity;
} | null> {
  const identity = await resolveStudentIdentity(studentId);
  if (!identity) return null;

  const activeForm = await getActiveConsentVersion("STUDENT");
  const { userId } = identity;

  const [
    ktProfile,
    ugaMap,
    studyCodeRow,
    consentRecords,
    progressRows,
    quizKpiRows,
    simAgg,
    matAgg,
    recAgg,
    diagCoachCount,
    convCountRows,
    feedbackCount,
    surveyCountRows,
    consentCount,
    enrollmentCount,
    messageCount,
    guardrailCount,
    annotation,
  ] = await Promise.all([
    getStudentKnowledgeProfile(studentId),
    !identity.isDeletedAccount && userId && identity.email
      ? resolveBatchStudentUgaIds([
          {
            studentId,
            userId,
            email: identity.email,
            firstName: identity.firstName ?? "",
            lastName: identity.lastName ?? "",
            classIds: identity.classes.map((c) => c.id),
          },
        ])
      : Promise.resolve(new Map<string, ResolvedUgaId>()),
    userId
      ? prisma.studentStudyCode.findUnique({
          where: { userId },
          select: { studyCode: true },
        })
      : Promise.resolve(null),
    userId ? loadNormalizedStudentConsents([userId]) : Promise.resolve([]),
    !identity.isDeletedAccount
      ? prisma.quizProgress.findMany({
          where: { studentId },
          orderBy: { updatedAt: "desc" },
          select: {
            classId: true,
            quizId: true,
            status: true,
            bestScore: true,
            manualGrade: true,
            class: { select: { name: true } },
            quiz: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    prisma.$queryRaw<
      Array<{
        standardCompleted: number | bigint;
        avgStandardScore: number | null;
        alternativeRuns: number | bigint;
        totalRuns: number | bigint;
      }>
    >(Prisma.sql`
      SELECT
        SUM(CASE WHEN isCompleted = 1 AND isAlternative = 0 THEN 1 ELSE 0 END) AS standardCompleted,
        AVG(CASE WHEN isCompleted = 1 AND isAlternative = 0 THEN score END) AS avgStandardScore,
        SUM(CASE WHEN isAlternative = 1 THEN 1 ELSE 0 END) AS alternativeRuns,
        COUNT(*) AS totalRuns
      FROM (
        SELECT
          CASE WHEN qa.completedAt IS NOT NULL OR er.completedAt IS NOT NULL THEN 1 ELSE 0 END AS isCompleted,
          CASE WHEN qa.practiceVersionId IS NOT NULL OR er.practiceVersionName IS NOT NULL THEN 1 ELSE 0 END AS isAlternative,
          COALESCE(er.score, qa.score) AS score
        FROM "QuizAttempt" qa
        LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
        WHERE qa.studentId = ${studentId}
        UNION ALL
        SELECT
          1 AS isCompleted,
          CASE WHEN er.practiceVersionName IS NOT NULL THEN 1 ELSE 0 END AS isAlternative,
          er.score AS score
        FROM "ExamResult" er
        WHERE er.studentId = ${studentId}
          AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId)
        UNION ALL
        SELECT
          CASE WHEN qpa.completedAt IS NOT NULL THEN 1 ELSE 0 END AS isCompleted,
          1 AS isAlternative,
          qpa.score AS score
        FROM "QuizPracticeAttempt" qpa
        WHERE qpa.studentId = ${studentId}
          AND (
            qpa.quizAttemptId IS NULL
            OR (
              NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = qpa.quizAttemptId)
              AND NOT EXISTS (SELECT 1 FROM "ExamResult" er WHERE er.quizAttemptId = qpa.quizAttemptId)
            )
          )
      )
    `),
    prisma.simulationSession.aggregate({
      where: { studentId },
      _count: { _all: true },
      _sum: { activeMs: true },
    }),
    prisma.learningResourceSession.aggregate({
      where: { studentId },
      _count: { _all: true },
      _sum: { activeMs: true },
    }),
    prisma.$queryRaw<
      Array<{ cnt: number | bigint; totalDurationMs: number | bigint | null }>
    >(Prisma.sql`
      SELECT
        COUNT(*) AS cnt,
        SUM(MAX(0, ${epochMsSql("lastEventAt")} - ${epochMsSql("startedAt")})) AS totalDurationMs
      FROM "SessionRecording"
      WHERE studentId = ${studentId}
    `),
    prisma.wrongAnswerCoachSession.count({ where: { studentId } }),
    userId
      ? prisma.$queryRaw<
          Array<{ isCoach: number; cnt: number | bigint }>
        >(Prisma.sql`
          SELECT
            CASE WHEN coachResultId IS NOT NULL THEN 1 ELSE 0 END AS isCoach,
            COUNT(*) AS cnt
          FROM "AssistantConversation"
          WHERE userId = ${userId} AND audience = 'student' AND messageCount > 0
          GROUP BY isCoach
        `)
      : Promise.resolve([]),
    userId
      ? prisma.contentFeedback.count({
          where: { authorUserId: userId, audience: "STUDENT" },
        })
      : Promise.resolve(0),
    userId
      ? prisma.$queryRaw<Array<{ cnt: number | bigint }>>(Prisma.sql`
          SELECT COUNT(DISTINCT responseId) AS cnt
          FROM (
            SELECT id AS responseId FROM "SurveyResponse" WHERE userId = ${userId} AND role = 'STUDENT'
            UNION
            SELECT sv.id AS responseId
            FROM "SurveyInvite" si
            INNER JOIN "SurveyResponse" sv ON sv.id = si.responseId
            WHERE si.userId = ${userId} AND sv.role = 'STUDENT'
          )
        `)
      : Promise.resolve([{ cnt: 0 }]),
    userId
      ? prisma.consentRecord.count({ where: { userId, role: "STUDENT" } })
      : Promise.resolve(0),
    !identity.isDeletedAccount
      ? prisma.classEnrollment.count({ where: { studentId } })
      : Promise.resolve(0),
    userId
      ? prisma.message.count({
          where: { senderUserId: userId, direction: "STUDENT_TO_TEACHER" },
        })
      : Promise.resolve(0),
    userId
      ? prisma.guardrailEvent.count({ where: { userId } })
      : Promise.resolve(0),
    loadSingleAnnotation("STUDENT", studentId),
  ]);

  const activeConsent = activeForm
    ? consentRecords.find((r) => r.formVersionId === activeForm.id)
    : undefined;
  const anyAgree = consentRecords.some((r) => r.decision === "AGREE");
  const latestAny = consentRecords[0];
  const consentStatus: "AGREE" | "DECLINE" | "NONE" =
    activeConsent?.decision === "AGREE"
      ? "AGREE"
      : activeConsent?.decision === "DECLINE"
        ? "DECLINE"
        : "NONE";

  const guidedCoachCount = Number(
    convCountRows.find((r) => r.isCoach === 1)?.cnt ?? 0,
  );
  const assistantCount = Number(
    convCountRows.find((r) => r.isCoach === 0)?.cnt ?? 0,
  );
  const quizKpi = quizKpiRows[0];
  const quizTotalRuns = Number(quizKpi?.totalRuns ?? 0);
  const surveyCount = Number(surveyCountRows[0]?.cnt ?? 0);
  const recCount = Number(recAgg[0]?.cnt ?? 0);
  const totalEvents =
    quizTotalRuns +
    simAgg._count._all +
    matAgg._count._all +
    recCount +
    diagCoachCount +
    guidedCoachCount +
    assistantCount +
    feedbackCount +
    surveyCount +
    consentCount +
    enrollmentCount +
    messageCount +
    guardrailCount;

  const uga = ugaMap.get(studentId) ?? { ugaId: null, ambiguous: false };

  return {
    identity,
    ktProfile,
    profile: {
      studentId,
      userId,
      isDeletedAccount: identity.isDeletedAccount,
      name: identity.name,
      email: identity.email,
      username: identity.username,
      createdAt: identity.createdAt?.toISOString() ?? null,
      ugaId: uga.ugaId,
      ugaIdAmbiguous: uga.ambiguous,
      studyCode: studyCodeRow?.studyCode ?? null,
      consent: {
        activeFormVersion: activeForm?.version ?? null,
        status: consentStatus,
        supersededAgree: consentStatus === "NONE" && anyAgree,
        interviewRecordingChoice:
          activeConsent?.interviewRecordingChoice ??
          latestAny?.interviewRecordingChoice ??
          null,
        latestRecordId: activeConsent?.id ?? latestAny?.id ?? null,
        latestSignedAt:
          (activeConsent?.signedAtMs ?? latestAny?.signedAtMs) !== undefined
            ? new Date(
                (activeConsent?.signedAtMs ?? latestAny?.signedAtMs)!,
              ).toISOString()
            : null,
      },
      allClassesResearchExcluded: allClassesResearchExcluded(
        "STUDENT",
        identity.classes,
      ),
      classes: identity.classes.map((c) => ({
        id: c.id,
        name: c.name,
        joinedAt: c.joinedAt.toISOString(),
        disabled: c.disabled,
        researchExcluded: c.researchExcluded,
      })),
      quizProgress: progressRows.map((p) => ({
        classId: p.classId,
        className: p.class.name,
        quizId: p.quizId,
        quizName: p.quiz.name,
        status: p.status,
        bestScore: p.bestScore,
        manualGrade: p.manualGrade,
      })),
      kpis: {
        totalEvents,
        quizzesCompleted: Number(quizKpi?.standardCompleted ?? 0),
        avgQuizScore:
          quizKpi?.avgStandardScore !== null &&
          quizKpi?.avgStandardScore !== undefined
            ? Math.round(Number(quizKpi.avgStandardScore) * 10) / 10
            : null,
        alternativeAttempts: Number(quizKpi?.alternativeRuns ?? 0),
        simulationSessions: simAgg._count._all,
        simulationActiveMs: simAgg._sum.activeMs ?? 0,
        materialSessions: matAgg._count._all,
        materialActiveMs: matAgg._sum.activeMs ?? 0,
        sessionRecordings: recCount,
        recordingDurationMs: Number(recAgg[0]?.totalDurationMs ?? 0),
        coachSessions: diagCoachCount + guidedCoachCount,
        assistantConversations: assistantCount,
        feedbackCount,
        surveyCount,
      },
      annotation,
    },
  };
}

// ─── Unified Keyset-Paginated Student Timeline Query ─────────────────────────

type RawUnionRow = {
  ts: number | bigint;
  src: TimelineSource;
  id: string;
  category: TimelineCategory;
  quizId: string | null;
};

function buildTimelineUnionSql(
  studentId: string,
  userId: string | null,
): Prisma.Sql {
  const branches: Prisma.Sql[] = [
    // 1a. Live QuizAttempt (merged with ExamResult & deterministic linked QuizPracticeAttempt).
    // Always ordered by immutable qa.startedAt so completing an active attempt mid-pagination
    // never shifts an event across an active keyset cursor in either direction.
    Prisma.sql`
      SELECT
        ${epochMsSql("qa.startedAt")} AS ts,
        'quiz_run' AS src,
        qa.id AS id,
        CASE
          WHEN qa.completedAt IS NULL AND er.completedAt IS NULL THEN 'quiz_in_progress'
          WHEN qa.practiceVersionId IS NOT NULL OR er.practiceVersionName IS NOT NULL THEN 'quiz_alternative'
          ELSE 'quiz_completed'
        END AS category,
        COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL}) AS quizId,
        COALESCE(er.subtopicName, q.name, qa.practiceVersionName, '') || ' ' || COALESCE(qa.practiceVersionName, '') || ' ' || COALESCE(er.className, c.name, '') AS searchText
      FROM "QuizAttempt" qa
      LEFT JOIN "ExamResult" er ON er.quizAttemptId = qa.id
      LEFT JOIN "Subtopic" q ON q.id = COALESCE(qa.subtopicId, er.subtopicId, ${LINKED_PRACTICE_QUIZ_ID_SQL})
      LEFT JOIN "Class" c ON c.id = qa.classId
      WHERE qa.studentId = ${studentId}
    `,
    // 1b. Orphaned ExamResult (QuizAttempt deleted)
    Prisma.sql`
      SELECT
        ${epochMsSql("er.completedAt")} AS ts,
        'quiz_run' AS src,
        er.quizAttemptId AS id,
        CASE
          WHEN er.practiceVersionName IS NOT NULL THEN 'quiz_alternative'
          ELSE 'quiz_completed'
        END AS category,
        er.subtopicId AS quizId,
        COALESCE(er.subtopicName, '') || ' ' || COALESCE(er.practiceVersionName, '') || ' ' || COALESCE(er.className, '') AS searchText
      FROM "ExamResult" er
      WHERE er.studentId = ${studentId}
        AND NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = er.quizAttemptId)
    `,
    // 1c. Standalone or orphaned QuizPracticeAttempt (ordered by immutable startedAt)
    Prisma.sql`
      SELECT
        ${epochMsSql("qpa.startedAt")} AS ts,
        'quiz_run' AS src,
        ('practice:' || qpa.id) AS id,
        CASE
          WHEN qpa.completedAt IS NULL THEN 'quiz_in_progress'
          ELSE 'quiz_alternative'
        END AS category,
        qpa.quizId AS quizId,
        COALESCE(qpa.versionName, '') || ' ' || COALESCE(q.name, '') || ' ' || COALESCE(c.name, '') AS searchText
      FROM "QuizPracticeAttempt" qpa
      LEFT JOIN "Subtopic" q ON q.id = qpa.quizId
      LEFT JOIN "Class" c ON c.id = qpa.classId
      WHERE qpa.studentId = ${studentId}
        AND (
          qpa.quizAttemptId IS NULL
          OR (
            NOT EXISTS (SELECT 1 FROM "QuizAttempt" qa WHERE qa.id = qpa.quizAttemptId)
            AND NOT EXISTS (SELECT 1 FROM "ExamResult" er WHERE er.quizAttemptId = qpa.quizAttemptId)
          )
        )
    `,
    // 2. SimulationSession
    Prisma.sql`
      SELECT
        ${epochMsSql("ss.startedAt")} AS ts,
        'simulation' AS src,
        ss.id AS id,
        'simulation' AS category,
        ss.quizId AS quizId,
        COALESCE(qs.title, '') || ' ' || COALESCE(qs.topic, '') || ' ' || COALESCE(q.name, '') || ' ' || COALESCE(ss.surface, '') AS searchText
      FROM "SimulationSession" ss
      LEFT JOIN "QuestionSimulation" qs ON qs.id = ss.simulationId
      LEFT JOIN "Subtopic" q ON q.id = ss.quizId
      WHERE ss.studentId = ${studentId}
    `,
    // 3. LearningResourceSession
    Prisma.sql`
      SELECT
        ${epochMsSql("lrs.openedAt")} AS ts,
        'material' AS src,
        lrs.id AS id,
        'material' AS category,
        lrs.quizId AS quizId,
        COALESCE(lm.title, lm.originalName, lrs.materialTitle, '') || ' ' || COALESCE(q.name, '') || ' ' || COALESCE(lrs.surface, '') AS searchText
      FROM "LearningResourceSession" lrs
      LEFT JOIN "LearningMaterial" lm ON lm.id = lrs.materialId
      LEFT JOIN "Subtopic" q ON q.id = lrs.quizId
      WHERE lrs.studentId = ${studentId}
    `,
    // 4. SessionRecording
    Prisma.sql`
      SELECT
        ${epochMsSql("sr.startedAt")} AS ts,
        'replay' AS src,
        sr.id AS id,
        'replay' AS category,
        NULL AS quizId,
        COALESCE(sr.entryPath, '') || ' ' || COALESCE(sr.areas, '') || ' ' || COALESCE(sr.deviceType, '') AS searchText
      FROM "SessionRecording" sr
      WHERE sr.studentId = ${studentId}
    `,
    // 5. WrongAnswerCoachSession (structured diagnostic coach)
    Prisma.sql`
      SELECT
        ${epochMsSql("wc.startedAt")} AS ts,
        'coach_diagnostic' AS src,
        wc.id AS id,
        'coach' AS category,
        wc.quizId AS quizId,
        COALESCE(q.name, '') || ' ' || COALESCE(wc.diagnosis, '') || ' ' || COALESCE(wc.diagnosisMisconceptionCode, '') || ' ' || COALESCE(wc.state, '') AS searchText
      FROM "WrongAnswerCoachSession" wc
      LEFT JOIN "Subtopic" q ON q.id = wc.quizId
      WHERE wc.studentId = ${studentId}
    `,
    // 6. ClassEnrollment
    Prisma.sql`
      SELECT
        ${epochMsSql("ce.joinedAt")} AS ts,
        'enrollment' AS src,
        ce.id AS id,
        'enrollment' AS category,
        NULL AS quizId,
        COALESCE(c.name, '') AS searchText
      FROM "ClassEnrollment" ce
      LEFT JOIN "Class" c ON c.id = ce.classId
      WHERE ce.studentId = ${studentId}
    `,
  ];

  if (userId) {
    // 7. AssistantConversation (guided coach + study assistant; exclude empty 0-msg rows)
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("ac.createdAt")} AS ts,
        CASE WHEN ac.coachResultId IS NOT NULL THEN 'coach_chat' ELSE 'assistant' END AS src,
        ac.id AS id,
        CASE WHEN ac.coachResultId IS NOT NULL THEN 'coach' ELSE 'assistant' END AS category,
        er.subtopicId AS quizId,
        COALESCE(ac.title, '') || ' ' || COALESCE(er.subtopicName, '') AS searchText
      FROM "AssistantConversation" ac
      LEFT JOIN "ExamResult" er ON er.quizAttemptId = ac.coachResultId AND er.studentId = ${studentId}
      WHERE ac.userId = ${userId}
        AND ac.audience = 'student'
        AND ac.messageCount > 0
    `);

    // 8. ContentFeedback
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("cf.createdAt")} AS ts,
        'feedback' AS src,
        cf.id AS id,
        'feedback' AS category,
        cf.quizId AS quizId,
        COALESCE(cf.subjectLabel, '') || ' ' || COALESCE(cf.comment, '') || ' ' || COALESCE(cf.quizName, '') AS searchText
      FROM "ContentFeedback" cf
      WHERE cf.authorUserId = ${userId} AND cf.audience = 'STUDENT'
    `);

    // 9. SurveyResponse (direct userId OR verified SurveyInvite.responseId link)
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("sv.submittedAt")} AS ts,
        'survey' AS src,
        sv.id AS id,
        'survey' AS category,
        NULL AS quizId,
        COALESCE(sf.title, '') || ' ' || COALESCE(sv.kind, '') AS searchText
      FROM "SurveyResponse" sv
      INNER JOIN "SurveyForm" sf ON sf.id = sv.formId
      WHERE sv.role = 'STUDENT'
        AND (
          sv.userId = ${userId}
          OR EXISTS (
            SELECT 1 FROM "SurveyInvite" si
            WHERE si.responseId = sv.id AND si.userId = ${userId}
          )
        )
    `);

    // 10. ConsentRecord
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("cr.signedAt")} AS ts,
        'consent' AS src,
        cr.id AS id,
        'consent' AS category,
        NULL AS quizId,
        COALESCE(cr.decision, '') || ' ' || COALESCE(cfv.version, '') || ' ' || COALESCE(cfv.title, '') AS searchText
      FROM "ConsentRecord" cr
      LEFT JOIN "ConsentFormVersion" cfv ON cfv.id = cr.formVersionId
      WHERE cr.userId = ${userId} AND cr.role = 'STUDENT'
    `);

    // 11. Message (STUDENT_TO_TEACHER)
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("m.createdAt")} AS ts,
        'message' AS src,
        m.id AS id,
        'message' AS category,
        NULL AS quizId,
        COALESCE(m.subject, '') || ' ' || COALESCE(c.name, '') AS searchText
      FROM "Message" m
      LEFT JOIN "Class" c ON c.id = m.classId
      WHERE m.senderUserId = ${userId} AND m.direction = 'STUDENT_TO_TEACHER'
    `);

    // 12. GuardrailEvent
    branches.push(Prisma.sql`
      SELECT
        ${epochMsSql("ge.createdAt")} AS ts,
        'guardrail' AS src,
        ge.id AS id,
        'guardrail' AS category,
        NULL AS quizId,
        COALESCE(ge.surface, '') || ' ' || COALESCE(ge.reasons, '') AS searchText
      FROM "GuardrailEvent" ge
      WHERE ge.userId = ${userId}
    `);
  }

  return Prisma.join(branches, " UNION ALL ");
}

export async function getAdminStudentTimelinePage(
  studentId: string,
  params: StudentTimelineParams,
  preResolvedIdentity?: ResolvedStudentIdentity,
): Promise<StudentTimelinePageResponse | null> {
  const identity =
    preResolvedIdentity ?? (await resolveStudentIdentity(studentId));
  if (!identity) return null;

  const unionSql = buildTimelineUnionSql(studentId, identity.userId);

  const baseConditions: Prisma.Sql[] = [Prisma.sql`1 = 1`];
  if (params.quizId) {
    baseConditions.push(Prisma.sql`u.quizId = ${params.quizId}`);
  }
  if (params.fromMs !== null) {
    baseConditions.push(Prisma.sql`u.ts >= ${params.fromMs}`);
  }
  if (params.toMs !== null) {
    baseConditions.push(Prisma.sql`u.ts < ${params.toMs}`);
  }
  if (params.q) {
    const pattern = likePattern(params.q);
    baseConditions.push(Prisma.sql`u.searchText LIKE ${pattern} ESCAPE '\\'`);
  }
  const baseWhereSql = Prisma.join(baseConditions, " AND ");

  const pageConditions: Prisma.Sql[] = [baseWhereSql];
  if (params.categories.length > 0) {
    const catsSql = Prisma.join(params.categories.map((c) => Prisma.sql`${c}`));
    pageConditions.push(Prisma.sql`u.category IN (${catsSql})`);
  }

  if (params.cursor) {
    const { ts, src, id } = params.cursor;
    if (params.order === "desc") {
      pageConditions.push(
        Prisma.sql`(u.ts < ${ts} OR (u.ts = ${ts} AND (u.src < ${src} OR (u.src = ${src} AND u.id < ${id}))))`,
      );
    } else {
      pageConditions.push(
        Prisma.sql`(u.ts > ${ts} OR (u.ts = ${ts} AND (u.src > ${src} OR (u.src = ${src} AND u.id > ${id}))))`,
      );
    }
  }
  const pageWhereSql = Prisma.join(pageConditions, " AND ");
  const orderSql =
    params.order === "desc"
      ? Prisma.sql`u.ts DESC, u.src DESC, u.id DESC`
      : Prisma.sql`u.ts ASC, u.src ASC, u.id ASC`;

  const [countRows, rawRows, quizIdRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{ category: string; cnt: number | bigint }>
    >(Prisma.sql`
      WITH timeline_union AS (${unionSql})
      SELECT u.category AS category, COUNT(*) AS cnt
      FROM timeline_union u
      WHERE ${baseWhereSql}
      GROUP BY u.category
    `),
    prisma.$queryRaw<RawUnionRow[]>(Prisma.sql`
      WITH timeline_union AS (${unionSql})
      SELECT u.ts AS ts, u.src AS src, u.id AS id, u.category AS category, u.quizId AS quizId
      FROM timeline_union u
      WHERE ${pageWhereSql}
      ORDER BY ${orderSql}
      LIMIT ${params.limit + 1}
    `),
    prisma.$queryRaw<Array<{ quizId: string }>>(Prisma.sql`
      WITH timeline_union AS (${unionSql})
      SELECT DISTINCT u.quizId AS quizId
      FROM timeline_union u
      WHERE u.quizId IS NOT NULL
    `),
  ]);

  const categoryCounts = emptyCategoryCounts();
  let totalBeforeCategory = 0;
  for (const row of countRows) {
    if ((TIMELINE_CATEGORIES as readonly string[]).includes(row.category)) {
      const n = Number(row.cnt);
      categoryCounts[row.category as TimelineCategory] = n;
      totalBeforeCategory += n;
    }
  }
  const totalMatching =
    params.categories.length === 0
      ? totalBeforeCategory
      : params.categories.reduce((sum, cat) => sum + categoryCounts[cat], 0);

  const hasMore = rawRows.length > params.limit;
  const pageSlice = hasMore ? rawRows.slice(0, params.limit) : rawRows;
  const lastRow = pageSlice[pageSlice.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeTimelineCursor({
          ts: Number(lastRow.ts),
          src: lastRow.src,
          id: lastRow.id,
        })
      : null;

  const [hydrated, quizzes] = await Promise.all([
    hydrateTimelineEvents(studentId, identity.userId, pageSlice),
    resolveStudentTimelineQuizzes(
      studentId,
      quizIdRows.map((r) => r.quizId),
    ),
  ]);

  return {
    studentId,
    events: hydrated.events,
    referencedRecordings: hydrated.referencedRecordings,
    categoryCounts,
    totalMatching,
    hasMore,
    nextCursor,
    quizzes,
  };
}

async function resolveStudentTimelineQuizzes(
  studentId: string,
  quizIds: string[],
): Promise<StudentTimelineQuizOption[]> {
  const unique = [...new Set(quizIds)];
  if (unique.length === 0) return [];
  const [live, snapshots] = await Promise.all([
    prisma.quiz.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    }),
    prisma.examResult.findMany({
      where: { studentId, quizId: { in: unique } },
      select: { quizId: true, quizName: true },
      distinct: ["quizId"],
    }),
  ]);
  const liveMap = new Map(live.map((q) => [q.id, q.name]));
  const snapMap = new Map(snapshots.map((s) => [s.quizId, s.quizName]));
  return unique
    .map((id) => ({
      id,
      name: liveMap.get(id) ?? snapMap.get(id) ?? "Deleted quiz",
      deleted: !liveMap.has(id),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Emitted-page hydration (narrow DTOs only) ───────────────────────────────

type ReplayHydrationRow = {
  id: string;
  startedAt: Date;
  lastEventAt: Date;
  endedAt: Date | null;
  areas: string;
  entryPath: string;
  deviceType: string;
  viewportWidth: number;
  viewportHeight: number;
  chunkCount: number;
  eventCount: number;
  byteCount: number;
};

function buildReplayTimelineEvent(
  r: ReplayHydrationRow,
  tsMsOverride?: number,
): StudentTimelineEvent {
  const tsMs = tsMsOverride ?? r.startedAt.getTime();
  const tsIso = new Date(tsMs).toISOString();
  const durationMs = Math.max(
    0,
    r.lastEventAt.getTime() - r.startedAt.getTime(),
  );
  const areas = parseAreas(r.areas);
  const entryPath = sanitizeReplayEntryPath(r.entryPath);
  return {
    eventKey: `replay:${r.id}`,
    id: r.id,
    source: "replay",
    category: "replay",
    timestamp: tsIso,
    timestampMs: tsMs,
    endedAt: r.lastEventAt.toISOString(),
    durationMs,
    title: `Recorded session (${formatOffset(durationMs)})`,
    subtitle: `Began on ${entryPath} · ${r.deviceType} (${r.viewportWidth}×${r.viewportHeight})`,
    classId: null,
    className: null,
    quizId: null,
    quizName: null,
    badges: areas.map((area) => ({
      label:
        area === "post_quiz"
          ? "Post-quiz"
          : area === "quiz"
            ? "Quiz taking"
            : area === "simulation"
              ? "Simulations"
              : "Materials",
      tone: "info",
    })),
    metrics: [
      { label: "Duration", value: formatOffset(durationMs) },
      { label: "Events", value: r.eventCount.toLocaleString() },
      {
        label: "Size",
        value:
          r.byteCount < 1024 * 1024
            ? `${Math.max(1, Math.round(r.byteCount / 1024))} KB`
            : `${(r.byteCount / 1024 / 1024).toFixed(1)} MB`,
      },
    ],
    detailPreview: null,
    inlineDetails: {
      replayMeta: {
        entryPath,
        deviceType: r.deviceType,
        viewportWidth: r.viewportWidth,
        viewportHeight: r.viewportHeight,
        areas,
        eventCount: r.eventCount,
        byteCount: r.byteCount,
        chunkCount: r.chunkCount,
      },
    },
    expandableDetail: null,
    action: {
      kind: "replay",
      recordingId: r.id,
      href: `/admin/session-replays/${r.id}`,
      label: "Watch replay",
    },
    replayMatch: null,
  };
}

async function hydrateTimelineEvents(
  studentId: string,
  userId: string | null,
  rows: RawUnionRow[],
): Promise<{
  events: StudentTimelineEvent[];
  referencedRecordings: Record<string, StudentTimelineEvent>;
}> {
  if (rows.length === 0) return { events: [], referencedRecordings: {} };

  const quizAttemptIds: string[] = [];
  const practiceIds: string[] = [];
  const simIds: string[] = [];
  const matIds: string[] = [];
  const recIds: string[] = [];
  const coachDiagIds: string[] = [];
  const convIds: string[] = [];
  const feedbackIds: string[] = [];
  const surveyIds: string[] = [];
  const consentIds: string[] = [];
  const enrollIds: string[] = [];
  const messageIds: string[] = [];
  const guardrailIds: string[] = [];

  let minTs = Infinity;
  let maxTs = -Infinity;

  for (const row of rows) {
    const ts = Number(row.ts);
    if (ts < minTs) minTs = ts;
    if (ts > maxTs) maxTs = ts;

    switch (row.src) {
      case "quiz_run":
        if (row.id.startsWith("practice:")) practiceIds.push(row.id.slice(9));
        else quizAttemptIds.push(row.id);
        break;
      case "simulation":
        simIds.push(row.id);
        break;
      case "material":
        matIds.push(row.id);
        break;
      case "replay":
        recIds.push(row.id);
        break;
      case "coach_diagnostic":
        coachDiagIds.push(row.id);
        break;
      case "coach_chat":
      case "assistant":
        convIds.push(row.id);
        break;
      case "feedback":
        feedbackIds.push(row.id);
        break;
      case "survey":
        surveyIds.push(row.id);
        break;
      case "consent":
        consentIds.push(row.id);
        break;
      case "enrollment":
        enrollIds.push(row.id);
        break;
      case "message":
        messageIds.push(row.id);
        break;
      case "guardrail":
        guardrailIds.push(row.id);
        break;
    }
  }

  const [
    attempts,
    examResults,
    linkedPractices,
    standalonePractices,
    sims,
    mats,
    recs,
    coachDiags,
    convs,
    feedbacks,
    surveys,
    consents,
    enrollments,
    messages,
    guardrails,
    overlappingRecordings,
  ] = await Promise.all([
    quizAttemptIds.length
      ? prisma.quizAttempt.findMany({
          where: { id: { in: quizAttemptIds }, studentId },
          select: {
            id: true,
            classId: true,
            quizId: true,
            score: true,
            startedAt: true,
            completedAt: true,
            practiceVersionName: true,
            _count: { select: { answers: true } },
          },
        })
      : Promise.resolve([]),
    quizAttemptIds.length
      ? prisma.examResult.findMany({
          where: { quizAttemptId: { in: quizAttemptIds }, studentId },
          select: {
            id: true,
            quizAttemptId: true,
            classId: true,
            quizId: true,
            className: true,
            quizName: true,
            score: true,
            correctCount: true,
            totalCount: true,
            completedAt: true,
            practiceVersionName: true,
            excludedCount: true,
            summaryStatus: true,
          },
        })
      : Promise.resolve([]),
    quizAttemptIds.length
      ? prisma.quizPracticeAttempt.findMany({
          where: { quizAttemptId: { in: quizAttemptIds }, studentId },
          select: {
            id: true,
            quizAttemptId: true,
            quizId: true,
            versionName: true,
            startedAt: true,
          },
        })
      : Promise.resolve([]),
    practiceIds.length
      ? prisma.quizPracticeAttempt.findMany({
          where: { id: { in: practiceIds }, studentId },
          select: {
            id: true,
            classId: true,
            quizId: true,
            versionName: true,
            score: true,
            startedAt: true,
            completedAt: true,
          },
        })
      : Promise.resolve([]),
    simIds.length
      ? prisma.simulationSession.findMany({
          where: { id: { in: simIds }, studentId },
          select: {
            id: true,
            simulationId: true,
            classId: true,
            quizId: true,
            attemptId: true,
            surface: true,
            viewport: true,
            startedAt: true,
            endedAt: true,
            dwellMs: true,
            activeMs: true,
            interactionCount: true,
            paramChanges: true,
            controlsJson: true,
          },
        })
      : Promise.resolve([]),
    matIds.length
      ? prisma.learningResourceSession.findMany({
          where: { id: { in: matIds }, studentId },
          select: {
            id: true,
            materialId: true,
            materialTitle: true,
            classId: true,
            quizId: true,
            attemptId: true,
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
            pagesViewedJson: true,
          },
        })
      : Promise.resolve([]),
    recIds.length
      ? prisma.sessionRecording.findMany({
          where: { id: { in: recIds }, studentId },
          select: {
            id: true,
            startedAt: true,
            lastEventAt: true,
            endedAt: true,
            areas: true,
            entryPath: true,
            deviceType: true,
            viewportWidth: true,
            viewportHeight: true,
            chunkCount: true,
            eventCount: true,
            byteCount: true,
          },
        })
      : Promise.resolve([]),
    coachDiagIds.length
      ? prisma.wrongAnswerCoachSession.findMany({
          where: { id: { in: coachDiagIds }, studentId },
          select: {
            id: true,
            attemptId: true,
            classId: true,
            quizId: true,
            questionIndex: true,
            state: true,
            endedReason: true,
            startedAt: true,
            completedAt: true,
            lastActivityAt: true,
            diagnosis: true,
            diagnosisMisconceptionCode: true,
            check3IsCorrect: true,
            heldOutIsCorrect: true,
            hasFlags: true,
          },
        })
      : Promise.resolve([]),
    convIds.length && userId
      ? prisma.assistantConversation.findMany({
          where: { id: { in: convIds }, userId },
          select: {
            id: true,
            title: true,
            messageCount: true,
            createdAt: true,
            lastMessageAt: true,
            coachResultId: true,
            coachQuestionNumber: true,
            archivedAt: true,
          },
        })
      : Promise.resolve([]),
    feedbackIds.length && userId
      ? prisma.contentFeedback.findMany({
          where: { id: { in: feedbackIds }, authorUserId: userId },
          select: {
            id: true,
            createdAt: true,
            subjectType: true,
            rating: true,
            comment: true,
            subjectLabel: true,
            subjectDetail: true,
            quizId: true,
            quizName: true,
            classId: true,
            className: true,
          },
        })
      : Promise.resolve([]),
    surveyIds.length
      ? prisma.surveyResponse.findMany({
          where: { id: { in: surveyIds } },
          select: {
            id: true,
            formId: true,
            kind: true,
            interviewOptIn: true,
            source: true,
            submittedAt: true,
            form: { select: { title: true, period: true } },
          },
        })
      : Promise.resolve([]),
    consentIds.length && userId
      ? prisma.consentRecord.findMany({
          where: { id: { in: consentIds }, userId },
          select: {
            id: true,
            decision: true,
            interviewRecordingChoice: true,
            deviceType: true,
            signedAt: true,
            formVersion: { select: { version: true, title: true } },
          },
        })
      : Promise.resolve([]),
    enrollIds.length
      ? prisma.classEnrollment.findMany({
          where: { id: { in: enrollIds }, studentId },
          select: {
            id: true,
            classId: true,
            joinedAt: true,
            class: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    messageIds.length && userId
      ? prisma.message.findMany({
          where: { id: { in: messageIds }, senderUserId: userId },
          select: {
            id: true,
            classId: true,
            subject: true,
            channels: true,
            createdAt: true,
            class: { select: { name: true } },
          },
        })
      : Promise.resolve([]),
    guardrailIds.length && userId
      ? prisma.guardrailEvent.findMany({
          where: { id: { in: guardrailIds }, userId },
          select: {
            id: true,
            createdAt: true,
            surface: true,
            blocked: true,
            reasons: true,
            feedback: { select: { message: true, status: true } },
          },
        })
      : Promise.resolve([]),
    // Fetch only recordings overlapping this page's time window using SQL
    // epoch-ms normalization so legacy integer-ms and ISO-8601 timestamps both match.
    Number.isFinite(minTs) && Number.isFinite(maxTs)
      ? prisma
          .$queryRaw<Array<{ id: string }>>(
            Prisma.sql`
            SELECT sr.id AS id
            FROM "SessionRecording" sr
            WHERE sr.studentId = ${studentId}
              AND ${epochMsSql("sr.startedAt")} <= ${maxTs + REPLAY_CORRELATION_TOLERANCE_MS}
              AND ${epochMsSql("sr.lastEventAt")} >= ${minTs - REPLAY_CORRELATION_TOLERANCE_MS}
          `,
          )
          .then((idRows) =>
            idRows.length > 0
              ? prisma.sessionRecording.findMany({
                  where: { id: { in: idRows.map((r) => r.id) }, studentId },
                  select: {
                    id: true,
                    startedAt: true,
                    lastEventAt: true,
                    endedAt: true,
                    areas: true,
                    entryPath: true,
                    deviceType: true,
                    viewportWidth: true,
                    viewportHeight: true,
                    chunkCount: true,
                    eventCount: true,
                    byteCount: true,
                    chunks: {
                      orderBy: { seq: "asc" },
                      select: { firstEventAt: true, lastEventAt: true },
                    },
                  },
                })
              : [],
          )
      : Promise.resolve([]),
  ]);

  // Resolve referenced live titles for emitted events in one batched pass.
  const coachResultIds = convs.flatMap((c) =>
    c.coachResultId ? [c.coachResultId] : [],
  );
  const coachResultRows = coachResultIds.length
    ? await prisma.examResult.findMany({
        where: { quizAttemptId: { in: coachResultIds }, studentId },
        select: {
          quizAttemptId: true,
          quizId: true,
          quizName: true,
          classId: true,
          className: true,
        },
      })
    : [];
  const coachResultMap = new Map(
    coachResultRows.map((r) => [r.quizAttemptId, r]),
  );

  const refQuizIds = new Set<string>();
  const refClassIds = new Set<string>();
  const refSimIds = new Set<string>();
  const refMatIds = new Set<string>();

  for (const a of attempts) {
    if (a.quizId) refQuizIds.add(a.quizId);
    refClassIds.add(a.classId);
  }
  for (const er of examResults) {
    refQuizIds.add(er.quizId);
    refClassIds.add(er.classId);
  }
  for (const p of linkedPractices) refQuizIds.add(p.quizId);
  for (const p of standalonePractices) {
    refQuizIds.add(p.quizId);
    refClassIds.add(p.classId);
  }
  for (const s of sims) {
    refSimIds.add(s.simulationId);
    if (s.quizId) refQuizIds.add(s.quizId);
    if (s.classId) refClassIds.add(s.classId);
  }
  for (const m of mats) {
    refMatIds.add(m.materialId);
    if (m.quizId) refQuizIds.add(m.quizId);
    if (m.classId) refClassIds.add(m.classId);
  }
  for (const c of coachDiags) {
    refQuizIds.add(c.quizId);
    refClassIds.add(c.classId);
  }

  const [liveQuizzes, liveClasses, liveSims, liveMats] = await Promise.all([
    refQuizIds.size
      ? prisma.quiz.findMany({
          where: { id: { in: [...refQuizIds] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    refClassIds.size
      ? prisma.class.findMany({
          where: { id: { in: [...refClassIds] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    refSimIds.size
      ? prisma.questionSimulation.findMany({
          where: { id: { in: [...refSimIds] } },
          select: { id: true, title: true, topic: true },
        })
      : Promise.resolve([]),
    refMatIds.size
      ? prisma.learningMaterial.findMany({
          where: { id: { in: [...refMatIds] } },
          select: { id: true, title: true, originalName: true },
        })
      : Promise.resolve([]),
  ]);

  const quizNameMap = new Map(liveQuizzes.map((q) => [q.id, q.name]));
  const classNameMap = new Map(liveClasses.map((c) => [c.id, c.name]));
  const simMap = new Map(liveSims.map((s) => [s.id, s]));
  const matMap = new Map(liveMats.map((m) => [m.id, m]));

  const attemptMap = new Map(attempts.map((a) => [a.id, a]));
  const examResultMap = new Map(
    examResults.map((er) => [er.quizAttemptId, er]),
  );
  const linkedPracticeMap = new Map<
    string,
    { quizId: string; versionName: string }
  >();
  const sortedLinkedPractices = [...linkedPractices].sort(
    (a, b) =>
      b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id),
  );
  for (const p of sortedLinkedPractices) {
    if (p.quizAttemptId && !linkedPracticeMap.has(p.quizAttemptId)) {
      linkedPracticeMap.set(p.quizAttemptId, {
        quizId: p.quizId,
        versionName: p.versionName,
      });
    }
  }
  const standalonePracticeMap = new Map(
    standalonePractices.map((p) => [p.id, p]),
  );
  const simRowMap = new Map(sims.map((s) => [s.id, s]));
  const matRowMap = new Map(mats.map((m) => [m.id, m]));
  const recRowMap = new Map(recs.map((r) => [r.id, r]));
  const coachDiagMap = new Map(coachDiags.map((c) => [c.id, c]));
  const convRowMap = new Map(convs.map((c) => [c.id, c]));
  const feedbackRowMap = new Map(feedbacks.map((f) => [f.id, f]));
  const surveyRowMap = new Map(surveys.map((s) => [s.id, s]));
  const consentRowMap = new Map(consents.map((c) => [c.id, c]));
  const enrollRowMap = new Map(enrollments.map((e) => [e.id, e]));
  const messageRowMap = new Map(messages.map((m) => [m.id, m]));
  const guardrailRowMap = new Map(guardrails.map((g) => [g.id, g]));

  const recordingWindows: RecordingWindow[] = overlappingRecordings.map(
    (r) => ({
      recordingId: r.id,
      startedAtMs: r.startedAt.getTime(),
      lastEventAtMs: r.lastEventAt.getTime(),
      areas: parseAreas(r.areas),
      chunks: r.chunks.map((ch) => ({
        firstEventAtMs: ch.firstEventAt.getTime(),
        lastEventAtMs: ch.lastEventAt.getTime(),
      })),
    }),
  );

  const events: StudentTimelineEvent[] = [];

  for (const row of rows) {
    const tsMs = Number(row.ts);
    const tsIso = new Date(tsMs).toISOString();
    let ev: StudentTimelineEvent | null = null;

    if (row.src === "quiz_run") {
      if (row.id.startsWith("practice:")) {
        const pid = row.id.slice(9);
        const p = standalonePracticeMap.get(pid);
        if (!p) continue;
        const singleQ = isSingleQuestionPracticeName(p.versionName);
        const quizName = quizNameMap.get(p.quizId) ?? "Deleted quiz";
        const className = classNameMap.get(p.classId) ?? "Deleted class";
        const durationMs =
          p.completedAt && p.startedAt
            ? Math.max(0, p.completedAt.getTime() - p.startedAt.getTime())
            : null;
        ev = {
          eventKey: `${row.src}:${row.id}`,
          id: row.id,
          source: row.src,
          category: p.completedAt ? "quiz_alternative" : "quiz_in_progress",
          timestamp: tsIso,
          timestampMs: tsMs,
          endedAt: p.completedAt?.toISOString() ?? null,
          durationMs,
          title: p.versionName,
          subtitle: singleQ
            ? `Single-question practice · ${quizName}`
            : `Practice quiz · ${quizName}`,
          classId: p.classId,
          className,
          quizId: p.quizId,
          quizName,
          badges: [
            {
              label: singleQ ? "Single-question practice" : "Practice quiz",
              tone: "info",
            },
            {
              label: p.completedAt ? "Completed" : "In progress",
              tone: p.completedAt ? "success" : "warning",
            },
          ],
          metrics: [
            ...(p.score !== null
              ? [{ label: "Score", value: `${Math.round(p.score * 10) / 10}%` }]
              : []),
            ...(durationMs !== null && durationMs > 0
              ? [{ label: "Duration", value: formatDurationMs(durationMs) }]
              : []),
          ],
          detailPreview: null,
          expandableDetail: null,
          action: null,
          replayMatch: null,
        };
      } else {
        const attempt = attemptMap.get(row.id);
        const er = examResultMap.get(row.id);
        const linkedP = linkedPracticeMap.get(row.id);
        if (!attempt && !er) continue;

        const quizId = attempt?.quizId ?? er?.quizId ?? linkedP?.quizId ?? null;
        const quizName =
          er?.quizName ??
          (quizId ? quizNameMap.get(quizId) : null) ??
          "Deleted quiz";
        const classId = er?.classId ?? attempt?.classId ?? null;
        const className =
          er?.className ??
          (classId ? classNameMap.get(classId) : null) ??
          "Deleted class";
        const altName =
          er?.practiceVersionName ??
          attempt?.practiceVersionName ??
          linkedP?.versionName ??
          null;
        const isCompleted = Boolean(er?.completedAt ?? attempt?.completedAt);
        const score = er?.score ?? attempt?.score ?? null;
        const durationMs =
          attempt?.startedAt && (er?.completedAt ?? attempt?.completedAt)
            ? Math.max(
                0,
                (er?.completedAt ?? attempt!.completedAt!).getTime() -
                  attempt.startedAt.getTime(),
              )
            : null;
        const category: TimelineCategory = !isCompleted
          ? "quiz_in_progress"
          : altName
            ? "quiz_alternative"
            : "quiz_completed";

        ev = {
          eventKey: `${row.src}:${row.id}`,
          id: row.id,
          source: row.src,
          category,
          timestamp: tsIso,
          timestampMs: tsMs,
          endedAt:
            (er?.completedAt ?? attempt?.completedAt)?.toISOString() ?? null,
          durationMs,
          title: altName ? `${quizName} (${altName})` : quizName,
          subtitle: altName
            ? "Alternative-version retake"
            : isCompleted
              ? "Graded quiz attempt"
              : "Quiz attempt in progress",
          classId,
          className,
          quizId,
          quizName,
          badges: [
            ...(altName
              ? [{ label: "Alternative retake", tone: "info" as const }]
              : []),
            {
              label: isCompleted ? "Completed" : "In progress",
              tone: isCompleted ? "success" : "warning",
            },
            ...(isCompleted && !er
              ? [{ label: "No archive snapshot", tone: "neutral" as const }]
              : []),
          ],
          metrics: [
            ...(score !== null
              ? [{ label: "Score", value: `${Math.round(score * 10) / 10}%` }]
              : []),
            ...(er
              ? [
                  {
                    label: "Correct",
                    value: `${er.correctCount}/${er.totalCount}`,
                  },
                ]
              : attempt && !isCompleted
                ? [
                    {
                      label: "Answered",
                      value: String(attempt._count.answers),
                    },
                  ]
                : []),
            ...(durationMs !== null && durationMs > 0
              ? [{ label: "Duration", value: formatDurationMs(durationMs) }]
              : []),
          ],
          detailPreview:
            er && er.excludedCount > 0
              ? `${er.excludedCount} previously correct question${er.excludedCount === 1 ? "" : "s"} skipped`
              : null,
          expandableDetail:
            er && er.summaryStatus === "READY"
              ? {
                  source: "quiz_summary",
                  eventId: er.quizAttemptId,
                  label: "Show AI summary",
                }
              : null,
          action:
            er && classId
              ? {
                  kind: "attempt_review",
                  href: `/admin/classes/${classId}/students/${studentId}/attempts/${er.quizAttemptId}?returnTo=${encodeURIComponent(`/admin/students/${studentId}`)}`,
                  label: "Full attempt review",
                }
              : null,
          replayMatch: null,
        };
      }
    } else if (row.src === "simulation") {
      const s = simRowMap.get(row.id);
      if (!s) continue;
      const simMeta = simMap.get(s.simulationId);
      const quizName = s.quizId
        ? (quizNameMap.get(s.quizId) ?? "Deleted quiz")
        : null;
      const className = s.classId
        ? (classNameMap.get(s.classId) ?? "Deleted class")
        : null;
      const rawControls = safeJsonParse<Record<string, number>>(
        s.controlsJson,
        {},
      );
      const controls = Object.entries(rawControls)
        .filter(([, count]) => typeof count === "number" && count > 0)
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 12);

      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "simulation",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: s.endedAt?.toISOString() ?? null,
        durationMs: s.activeMs || s.dwellMs,
        title: simMeta?.title || "Removed simulation",
        subtitle: `${simulationSurfaceLabel(s.surface)} · ${simulationViewportLabel(s.viewport, s.surface)}`,
        classId: s.classId,
        className,
        quizId: s.quizId,
        quizName,
        badges: simMeta?.topic
          ? [{ label: simMeta.topic, tone: "neutral" }]
          : [],
        metrics: [
          { label: "Active", value: formatDurationMs(s.activeMs) },
          { label: "Open", value: formatDurationMs(s.dwellMs) },
          { label: "Interactions", value: String(s.interactionCount) },
          { label: "Control changes", value: String(s.paramChanges) },
        ],
        detailPreview: null,
        inlineDetails: controls.length > 0 ? { controls } : undefined,
        expandableDetail: null,
        action: null,
        replayMatch: null,
      };
    } else if (row.src === "material") {
      const m = matRowMap.get(row.id);
      if (!m) continue;
      const matMeta = matMap.get(m.materialId);
      const quizName = m.quizId
        ? (quizNameMap.get(m.quizId) ?? "Deleted quiz")
        : null;
      const className = m.classId
        ? (classNameMap.get(m.classId) ?? "Deleted class")
        : null;
      const pageRange =
        m.pageStart === null
          ? null
          : m.pageEnd === null || m.pageEnd === m.pageStart
            ? `p. ${m.pageStart}`
            : `pp. ${m.pageStart}–${m.pageEnd}`;
      const rawPages = safeJsonParse<Record<string, number>>(
        m.pagesViewedJson,
        {},
      );
      const pagesViewed = Object.entries(rawPages)
        .map(([p, ms]) => ({ page: Number(p), ms: Number(ms) }))
        .filter(
          (x) => Number.isFinite(x.page) && Number.isFinite(x.ms) && x.ms > 0,
        )
        .sort((a, b) => a.page - b.page)
        .slice(0, 20);

      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "material",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: m.endedAt?.toISOString() ?? null,
        durationMs: m.activeMs || m.dwellMs,
        title:
          matMeta?.title?.trim() ||
          matMeta?.originalName ||
          (m.materialTitle
            ? `${m.materialTitle} (removed)`
            : "Removed material"),
        subtitle: [
          m.recommended
            ? `Recommended${pageRange ? ` (${pageRange})` : ""}`
            : "Self-directed reading",
          resourceSurfaceLabel(m.surface),
        ].join(" · "),
        classId: m.classId,
        className,
        quizId: m.quizId,
        quizName,
        badges: m.recommended
          ? [{ label: "Recommended", tone: "info" }]
          : [{ label: "Library", tone: "neutral" }],
        metrics: [
          { label: "Active", value: formatDurationMs(m.activeMs) },
          { label: "Visible", value: formatDurationMs(m.dwellMs) },
          { label: "Pages", value: String(m.pagesViewed) },
          { label: "Clicks", value: String(m.clickCount) },
          ...(m.pdfOpenCount > 0
            ? [{ label: "PDF opens", value: String(m.pdfOpenCount) }]
            : []),
        ],
        detailPreview: null,
        inlineDetails: pagesViewed.length > 0 ? { pagesViewed } : undefined,
        expandableDetail: null,
        action: matMeta
          ? {
              kind: "material_link",
              href: `/admin/materials/${m.materialId}`,
              label: "Open material",
            }
          : null,
        replayMatch: null,
      };
    } else if (row.src === "replay") {
      const r = recRowMap.get(row.id);
      if (!r) continue;
      ev = buildReplayTimelineEvent(r, tsMs);
    } else if (row.src === "coach_diagnostic") {
      const c = coachDiagMap.get(row.id);
      if (!c) continue;
      const quizName = quizNameMap.get(c.quizId) ?? "Deleted quiz";
      const className = classNameMap.get(c.classId) ?? "Deleted class";
      const endDate = c.completedAt ?? c.lastActivityAt;
      const durationMs = Math.max(0, endDate.getTime() - c.startedAt.getTime());

      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "coach",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: c.completedAt?.toISOString() ?? null,
        durationMs,
        title: `Wrong Answer Coach · Q${c.questionIndex + 1}`,
        subtitle: `Diagnostic session · ${quizName}`,
        classId: c.classId,
        className,
        quizId: c.quizId,
        quizName,
        badges: [
          { label: "Diagnostic coach", tone: "info" },
          ...(c.diagnosis
            ? [
                {
                  label: c.diagnosisMisconceptionCode
                    ? `${c.diagnosis} (${c.diagnosisMisconceptionCode})`
                    : c.diagnosis,
                  tone:
                    c.diagnosis === "SLIP"
                      ? ("success" as const)
                      : ("warning" as const),
                },
              ]
            : [
                {
                  label: c.state.replaceAll("_", " "),
                  tone: "neutral" as const,
                },
              ]),
          ...(c.hasFlags
            ? [{ label: "Flagged", tone: "danger" as const }]
            : []),
        ],
        metrics: [
          ...(c.check3IsCorrect !== null
            ? [
                {
                  label: "Check 3",
                  value: c.check3IsCorrect ? "Correct" : "Incorrect",
                },
              ]
            : []),
          ...(c.heldOutIsCorrect !== null
            ? [
                {
                  label: "Held-out",
                  value: c.heldOutIsCorrect ? "Correct" : "Incorrect",
                },
              ]
            : []),
          ...(durationMs > 0
            ? [{ label: "Duration", value: formatDurationMs(durationMs) }]
            : []),
        ],
        detailPreview: null,
        expandableDetail: null,
        action: {
          kind: "coach_drawer",
          sessionId: c.id,
          label: "Inspect session",
        },
        replayMatch: null,
      };
    } else if (row.src === "coach_chat" || row.src === "assistant") {
      const c = convRowMap.get(row.id);
      if (!c) continue;
      const coachResult = c.coachResultId
        ? coachResultMap.get(c.coachResultId)
        : undefined;
      const durationMs = Math.max(
        0,
        c.lastMessageAt.getTime() - c.createdAt.getTime(),
      );
      const isCoach = Boolean(c.coachResultId);

      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: isCoach ? "coach" : "assistant",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: c.lastMessageAt.toISOString(),
        durationMs,
        title:
          c.title || (isCoach ? "Guided coach chat" : "Study assistant chat"),
        subtitle: isCoach
          ? [
              "Guided coach chat",
              coachResult?.quizName,
              c.coachQuestionNumber ? `Q${c.coachQuestionNumber}` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : "Study assistant conversation",
        classId: coachResult?.classId ?? null,
        className: coachResult?.className ?? null,
        quizId: coachResult?.quizId ?? null,
        quizName: coachResult?.quizName ?? null,
        badges: [
          ...(isCoach ? [{ label: "Guided chat", tone: "info" as const }] : []),
          {
            label: c.archivedAt ? "Archived" : "Live",
            tone: "neutral",
          },
        ],
        metrics: [
          {
            label: "Messages",
            value: String(c.messageCount),
          },
          ...(durationMs > 0
            ? [{ label: "Span", value: formatDurationMs(durationMs) }]
            : []),
        ],
        detailPreview: null,
        expandableDetail: null,
        action: {
          kind: "transcript_dialog",
          conversationId: c.id,
          label: "View transcript",
        },
        replayMatch: null,
      };
    } else if (row.src === "feedback") {
      const f = feedbackRowMap.get(row.id);
      if (!f) continue;
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "feedback",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: `Rated ${f.subjectLabel} (${f.rating}/5)`,
        subtitle: [
          f.subjectType === "SIMULATION"
            ? "Simulation feedback"
            : "Material feedback",
          f.subjectDetail,
        ]
          .filter(Boolean)
          .join(" · "),
        classId: f.classId,
        className: f.className,
        quizId: f.quizId,
        quizName: f.quizName,
        badges: [
          {
            label: `${f.rating}/5 ★`,
            tone:
              f.rating >= 4 ? "success" : f.rating <= 2 ? "danger" : "warning",
          },
        ],
        metrics: [],
        detailPreview: f.comment?.trim() || null,
        expandableDetail: null,
        action: null,
        replayMatch: null,
      };
    } else if (row.src === "survey") {
      const s = surveyRowMap.get(row.id);
      if (!s) continue;
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "survey",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: s.form.title,
        subtitle: `${s.kind === "PRE" ? "Pre-survey" : `Post-survey (Period ${s.form.period})`} · via ${s.source === "LINK" ? "email link" : "in-app"}`,
        classId: null,
        className: null,
        quizId: null,
        quizName: null,
        badges: s.interviewOptIn
          ? [{ label: "Interview opt-in", tone: "success" }]
          : [],
        metrics: [],
        detailPreview: null,
        expandableDetail: {
          source: "survey",
          eventId: s.id,
          label: "Show answers",
        },
        action: {
          kind: "survey_link",
          href: `/admin/surveys/${s.formId}/responses`,
          label: "Survey responses",
        },
        replayMatch: null,
      };
    } else if (row.src === "consent") {
      const c = consentRowMap.get(row.id);
      if (!c) continue;
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "consent",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: `IRB Consent: ${c.decision}`,
        subtitle: `${c.formVersion.title} (v${c.formVersion.version}) · ${c.deviceType}`,
        classId: null,
        className: null,
        quizId: null,
        quizName: null,
        badges: [
          {
            label: c.decision,
            tone: c.decision === "AGREE" ? "success" : "warning",
          },
          ...(c.interviewRecordingChoice
            ? [
                {
                  label: c.interviewRecordingChoice.replaceAll("_", " "),
                  tone: "neutral" as const,
                },
              ]
            : []),
        ],
        metrics: [],
        detailPreview: null,
        expandableDetail: null,
        action: {
          kind: "consent_pdf",
          href: `/api/admin/consent/${c.id}/pdf`,
          label: "Download PDF",
        },
        replayMatch: null,
      };
    } else if (row.src === "enrollment") {
      const e = enrollRowMap.get(row.id);
      if (!e) continue;
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "enrollment",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: `Joined ${e.class.name}`,
        subtitle: "Class enrollment",
        classId: e.classId,
        className: e.class.name,
        quizId: null,
        quizName: null,
        badges: [],
        metrics: [],
        detailPreview: null,
        expandableDetail: null,
        action: null,
        replayMatch: null,
      };
    } else if (row.src === "message") {
      const m = messageRowMap.get(row.id);
      if (!m) continue;
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "message",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: m.subject || "Message to teacher",
        subtitle: `Sent to teacher (${m.channels})`,
        classId: m.classId,
        className: m.class?.name ?? null,
        quizId: null,
        quizName: null,
        badges: [],
        metrics: [],
        detailPreview: null,
        expandableDetail: {
          source: "message",
          eventId: m.id,
          label: "Show message",
        },
        action: null,
        replayMatch: null,
      };
    } else if (row.src === "guardrail") {
      const g = guardrailRowMap.get(row.id);
      if (!g) continue;
      const reasons = safeJsonParse<string[]>(g.reasons, []);
      ev = {
        eventKey: `${row.src}:${row.id}`,
        id: row.id,
        source: row.src,
        category: "guardrail",
        timestamp: tsIso,
        timestampMs: tsMs,
        endedAt: null,
        durationMs: null,
        title: `Guardrail ${g.blocked ? "blocked" : "flagged"} (${g.surface})`,
        subtitle: reasons.length > 0 ? reasons.join(", ") : null,
        classId: null,
        className: null,
        quizId: null,
        quizName: null,
        badges: [
          {
            label: g.blocked ? "Blocked" : "Warned",
            tone: g.blocked ? "danger" : "warning",
          },
          ...(g.feedback
            ? [
                {
                  label: `Student report (${g.feedback.status})`,
                  tone: "info" as const,
                },
              ]
            : []),
        ],
        metrics: [],
        detailPreview: g.feedback?.message ?? null,
        inlineDetails: {
          guardrailReasons: reasons,
          guardrailFeedback: g.feedback,
        },
        expandableDetail: null,
        action: null,
        replayMatch: null,
      };
    }

    if (ev) {
      ev.replayMatch = matchEventToRecording(ev, recordingWindows);
      events.push(ev);
    }
  }

  const overlapRecMap = new Map(overlappingRecordings.map((r) => [r.id, r]));
  const referencedRecordings: Record<string, StudentTimelineEvent> = {};

  for (const ev of events) {
    const recId = ev.replayMatch?.recordingId;
    if (!recId || referencedRecordings[recId]) continue;
    const row = overlapRecMap.get(recId) ?? recRowMap.get(recId);
    if (row) {
      referencedRecordings[recId] = buildReplayTimelineEvent(row);
    }
  }

  return { events, referencedRecordings };
}

// ─── Lazy Detail Loader for Expandable Heavy Payloads ────────────────────────

export type { LazyEventDetailPayload };

export async function getAdminStudentEventDetail(
  studentId: string,
  source: string,
  eventId: string,
): Promise<LazyEventDetailPayload | null> {
  const identity = await resolveStudentIdentity(studentId);
  if (!identity) return null;

  if (source === "survey") {
    if (!identity.userId) return null;
    const response = await prisma.surveyResponse.findFirst({
      where: {
        id: eventId,
        role: "STUDENT",
        OR: [
          { userId: identity.userId },
          {
            form: {
              invites: {
                some: { responseId: eventId, userId: identity.userId },
              },
            },
          },
        ],
      },
      select: {
        answers: true,
        form: { select: { questions: true } },
      },
    });
    if (!response) return null;
    const questions = safeJsonParse<
      Array<{ id?: string; prompt?: string; text?: string }>
    >(response.form.questions, []);
    const answers = safeJsonParse<Record<string, string | string[]>>(
      response.answers,
      {},
    );
    const items = questions
      .filter((q) => q.id && answers[q.id] !== undefined)
      .map((q) => {
        const raw = answers[q.id!];
        return {
          prompt: q.prompt || q.text || q.id!,
          answer: Array.isArray(raw) ? raw.join(", ") : String(raw ?? ""),
        };
      });
    // Include any answers whose question id was later removed from the form.
    const seen = new Set(questions.map((q) => q.id).filter(Boolean));
    for (const [qid, raw] of Object.entries(answers)) {
      if (seen.has(qid)) continue;
      items.push({
        prompt: qid,
        answer: Array.isArray(raw) ? raw.join(", ") : String(raw ?? ""),
      });
    }
    return { source: "survey", items };
  }

  if (source === "message") {
    if (!identity.userId) return null;
    const msg = await prisma.message.findFirst({
      where: {
        id: eventId,
        senderUserId: identity.userId,
        direction: "STUDENT_TO_TEACHER",
      },
      select: {
        subject: true,
        body: true,
        channels: true,
        class: { select: { name: true } },
      },
    });
    if (!msg) return null;
    return {
      source: "message",
      subject: msg.subject,
      body: msg.body,
      className: msg.class?.name ?? null,
      channels: msg.channels,
    };
  }

  if (source === "quiz_summary") {
    const er = await prisma.examResult.findFirst({
      where: { quizAttemptId: eventId, studentId },
      select: {
        summary: true,
        summaryStatus: true,
        recommendations: true,
      },
    });
    if (!er) return null;
    const recs = safeJsonParse<{ items?: unknown[] }>(er.recommendations, {});
    return {
      source: "quiz_summary",
      summary: er.summary,
      summaryStatus: er.summaryStatus,
      recommendationsCount: Array.isArray(recs.items) ? recs.items.length : 0,
    };
  }

  return null;
}

// Re-export feature list for callers.
export { STUDENT_FEATURES };
