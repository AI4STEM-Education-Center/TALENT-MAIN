import { Prisma } from "@prisma/client";
import { gunzipSync, gzipSync } from "node:zlib";
import { prisma } from "./prisma";
import {
  RECORDING_MAX_CHUNK_RAW_BYTES,
  REPLAY_AREAS,
  isReplayArea,
  type ReplayArea,
  validateReplayEvents,
  type ReplayEvent,
} from "./session-recording";

/**
 * Decode one uploaded batch into validated events. The browser sends either a
 * base64 gzip blob (the normal path) or the plain event array (the tiny
 * sendBeacon flush on page unload, where async compression isn't possible).
 * Returns null for anything malformed, over the size ceiling, or not a valid
 * event array.
 */
export function decodeUploadedEvents(
  encoding: "gzip" | "json",
  payload: string,
): { events: ReplayEvent[]; gzip: Buffer } | null {
  let raw: Buffer;
  try {
    raw =
      encoding === "gzip"
        ? gunzipSync(Buffer.from(payload, "base64"), {
            maxOutputLength: RECORDING_MAX_CHUNK_RAW_BYTES,
          })
        : Buffer.from(payload, "utf8");
  } catch {
    return null;
  }
  if (raw.length > RECORDING_MAX_CHUNK_RAW_BYTES) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return null;
  }
  const events = validateReplayEvents(parsed);
  if (!events) return null;

  // Always store gzip. A client-compressed body is kept as sent (it has just
  // been proven to inflate to a valid array); a plain one is compressed here.
  const gzip =
    encoding === "gzip" ? Buffer.from(payload, "base64") : gzipSync(raw);
  return { events, gzip };
}

/** Inflate a stored chunk back to its event array. */
export function inflateStoredChunk(data: Uint8Array): ReplayEvent[] {
  const raw = gunzipSync(data, {
    maxOutputLength: RECORDING_MAX_CHUNK_RAW_BYTES,
  });
  const parsed: unknown = JSON.parse(raw.toString("utf8"));
  return Array.isArray(parsed) ? (parsed as ReplayEvent[]) : [];
}

/** Canonical storage is empty or comma-wrapped tokens, e.g. ",quiz,material,". */
export function parseAreas(stored: string): ReplayArea[] {
  const tokens = new Set(stored.split(","));
  return REPLAY_AREAS.filter((area) => tokens.has(area));
}

/** Invalid/absent filters leave the list unrestricted. */
export function areaWhere(area: unknown): Prisma.SessionRecordingWhereInput {
  return isReplayArea(area) ? { areas: { contains: `,${area},` } } : {};
}

const POST_QUIZ_START_SLACK_MS = 5_000;
const POST_QUIZ_END_SLACK_MS = 60_000;

export type SessionRecordingListRow = {
  id: string;
  studentId: string;
  startedAt: Date;
  lastEventAt: Date;
  entryPath: string;
  deviceType: string;
  eventCount: number;
  byteCount: number;
  areas: string;
  student: {
    user: {
      firstName: string;
      lastName: string;
      email: string;
    };
  };
};

const EPOCH_MS = {
  recStart: Prisma.sql`CAST(ROUND(CASE WHEN typeof(r.startedAt) IN ('integer', 'real') THEN r.startedAt ELSE unixepoch(r.startedAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  recEnd: Prisma.sql`CAST(ROUND(CASE WHEN typeof(r.lastEventAt) IN ('integer', 'real') THEN r.lastEventAt ELSE unixepoch(r.lastEventAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  erEnd: Prisma.sql`CAST(ROUND(CASE WHEN typeof(er.completedAt) IN ('integer', 'real') THEN er.completedAt ELSE unixepoch(er.completedAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  coachStart: Prisma.sql`CAST(ROUND(CASE WHEN typeof(wc.startedAt) IN ('integer', 'real') THEN wc.startedAt ELSE unixepoch(wc.startedAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  simStart: Prisma.sql`CAST(ROUND(CASE WHEN typeof(ss.startedAt) IN ('integer', 'real') THEN ss.startedAt ELSE unixepoch(ss.startedAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  matStart: Prisma.sql`CAST(ROUND(CASE WHEN typeof(lrs.openedAt) IN ('integer', 'real') THEN lrs.openedAt ELSE unixepoch(lrs.openedAt, 'subsec') * 1000.0 END) AS INTEGER)`,
  convStart: Prisma.sql`CAST(ROUND(CASE WHEN typeof(ac.createdAt) IN ('integer', 'real') THEN ac.createdAt ELSE unixepoch(ac.createdAt, 'subsec') * 1000.0 END) AS INTEGER)`,
} as const;

function escapeLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

/**
 * Paginated, SQL-only session recording listing for `/admin/session-replays`.
 * Keeps student search, `post_quiz` overlap matching (for legacy recordings
 * captured before the explicit `,post_quiz,` tag), total count, and LIMIT/OFFSET
 * pagination entirely inside SQLite — avoiding `P2029` SQLite parameter-count
 * limits when more than 999 recordings match.
 */
export async function listSessionRecordingsPage(options: {
  q: string;
  area: ReplayArea | null;
  page: number;
  pageSize: number;
}): Promise<{ total: number; recordings: SessionRecordingListRow[] }> {
  const { q, area, page, pageSize } = options;
  const conditions: Prisma.Sql[] = [Prisma.sql`1 = 1`];

  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conditions.push(Prisma.sql`(
      u.firstName LIKE ${pattern} ESCAPE '\\'
      OR u.lastName LIKE ${pattern} ESCAPE '\\'
      OR u.email LIKE ${pattern} ESCAPE '\\'
    )`);
  }

  if (area === "post_quiz") {
    const {
      recStart,
      recEnd,
      erEnd,
      coachStart,
      simStart,
      matStart,
      convStart,
    } = EPOCH_MS;

    // Require quiz completion to fall inside the recording (with continued
    // post-submit recording) rather than before the recording began, to avoid
    // matching unrelated recordings started shortly after a quiz finished.
    conditions.push(Prisma.sql`(
      r.areas LIKE '%,post_quiz,%'
      OR r.entryPath LIKE '/student/results%'
      OR EXISTS (
        SELECT 1 FROM "ExamResult" er
        WHERE er.studentId = r.studentId
          AND ${erEnd} >= ${recStart}
          AND ${erEnd} <= (${recEnd} - 1000)
      )
      OR EXISTS (
        SELECT 1 FROM "WrongAnswerCoachSession" wc
        WHERE wc.studentId = r.studentId
          AND ${coachStart} >= (${recStart} - ${POST_QUIZ_START_SLACK_MS})
          AND ${coachStart} <= (${recEnd} + ${POST_QUIZ_END_SLACK_MS})
      )
      OR EXISTS (
        SELECT 1 FROM "AssistantConversation" ac
        WHERE ac.userId = s.userId
          AND ac.audience = 'student'
          AND ac.coachResultId IS NOT NULL
          AND ac.messageCount > 0
          AND ${convStart} >= (${recStart} - ${POST_QUIZ_START_SLACK_MS})
          AND ${convStart} <= (${recEnd} + ${POST_QUIZ_END_SLACK_MS})
      )
      OR EXISTS (
        SELECT 1 FROM "SimulationSession" ss
        WHERE ss.studentId = r.studentId
          AND ss.surface IN ('quiz_results', 'results_page', 'coach_recommendation', 'rail', 'mobile')
          AND ${simStart} >= (${recStart} - ${POST_QUIZ_START_SLACK_MS})
          AND ${simStart} <= (${recEnd} + ${POST_QUIZ_END_SLACK_MS})
      )
      OR EXISTS (
        SELECT 1 FROM "LearningResourceSession" lrs
        WHERE lrs.studentId = r.studentId
          AND lrs.surface IN ('results_recommendation', 'history_recommendation', 'coach_recommendation')
          AND ${matStart} >= (${recStart} - ${POST_QUIZ_START_SLACK_MS})
          AND ${matStart} <= (${recEnd} + ${POST_QUIZ_END_SLACK_MS})
      )
    )`);
  } else if (area) {
    conditions.push(Prisma.sql`r.areas LIKE ${`%,${area},%`}`);
  }

  const whereSql = Prisma.join(conditions, " AND ");
  const offset = (page - 1) * pageSize;

  const [countRows, pageRows] = await Promise.all([
    prisma.$queryRaw<Array<{ total: number | bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS total
      FROM "SessionRecording" r
      INNER JOIN "Student" s ON s.id = r.studentId
      INNER JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
    `),
    prisma.$queryRaw<
      Array<{
        id: string;
        studentId: string;
        startedAtMs: number | bigint;
        lastEventAtMs: number | bigint;
        entryPath: string;
        deviceType: string;
        eventCount: number;
        byteCount: number;
        areas: string;
        firstName: string;
        lastName: string;
        email: string;
      }>
    >(Prisma.sql`
      SELECT
        r.id AS id,
        r.studentId AS studentId,
        ${EPOCH_MS.recStart} AS startedAtMs,
        ${EPOCH_MS.recEnd} AS lastEventAtMs,
        r.entryPath AS entryPath,
        r.deviceType AS deviceType,
        r.eventCount AS eventCount,
        r.byteCount AS byteCount,
        r.areas AS areas,
        u.firstName AS firstName,
        u.lastName AS lastName,
        u.email AS email
      FROM "SessionRecording" r
      INNER JOIN "Student" s ON s.id = r.studentId
      INNER JOIN "User" u ON u.id = s.userId
      WHERE ${whereSql}
      ORDER BY startedAtMs DESC, r.id DESC
      LIMIT ${pageSize} OFFSET ${offset}
    `),
  ]);

  return {
    total: Number(countRows[0]?.total ?? 0),
    recordings: pageRows.map((row) => ({
      id: row.id,
      studentId: row.studentId,
      startedAt: new Date(Number(row.startedAtMs)),
      lastEventAt: new Date(Number(row.lastEventAtMs)),
      entryPath: row.entryPath,
      deviceType: row.deviceType,
      eventCount: Number(row.eventCount),
      byteCount: Number(row.byteCount),
      areas: row.areas,
      student: {
        user: {
          firstName: row.firstName,
          lastName: row.lastName,
          email: row.email,
        },
      },
    })),
  };
}
