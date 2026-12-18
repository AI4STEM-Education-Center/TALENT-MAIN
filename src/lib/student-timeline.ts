// Pure domain logic for the Admin & Researcher Student Explorer and 360°
// Student Activity Timeline. Kept free of Prisma, Next.js, and DOM imports so
// every parser, correlation rule, and visual grouper is directly unit-tested.

import type { ReplayArea } from "./session-recording";
import {
  MAX_SELECTED_TAGS,
  parseTagIdList,
  sanitizeSearchQuery,
  type ResearchAnnotationSummary,
  type ResearchTagFilterOption,
} from "./research-annotations";

// ─── Feature & category taxonomy ─────────────────────────────────────────────

export const STUDENT_FEATURES = [
  "quiz_completed",
  "quiz_in_progress",
  "quiz_alternative",
  "simulation",
  "material",
  "replay",
  "coach",
  "assistant",
  "feedback",
  "survey",
] as const;
export type StudentFeatureKey = (typeof STUDENT_FEATURES)[number];

export const STUDENT_FEATURE_LABELS: Record<StudentFeatureKey, string> = {
  quiz_completed: "Completed quizzes",
  quiz_in_progress: "In-progress quizzes",
  quiz_alternative: "Alternative / practice",
  simulation: "Simulations",
  material: "Learning materials",
  replay: "Session replays",
  coach: "Wrong Answer Coach",
  assistant: "Study Assistant",
  feedback: "Content feedback",
  survey: "Surveys",
};

export const TIMELINE_CATEGORIES = [
  ...STUDENT_FEATURES,
  "consent",
  "enrollment",
  "message",
  "guardrail",
] as const;
export type TimelineCategory = (typeof TIMELINE_CATEGORIES)[number];

export const TIMELINE_CATEGORY_LABELS: Record<TimelineCategory, string> = {
  ...STUDENT_FEATURE_LABELS,
  consent: "IRB Consent",
  enrollment: "Class enrollments",
  message: "Messages to teacher",
  guardrail: "Guardrail events",
};

export const TIMELINE_SOURCES = [
  "quiz_run",
  "simulation",
  "material",
  "replay",
  "coach_diagnostic",
  "coach_chat",
  "assistant",
  "feedback",
  "survey",
  "consent",
  "enrollment",
  "message",
  "guardrail",
] as const;
export type TimelineSource = (typeof TIMELINE_SOURCES)[number];

export const STUDENT_SORTS = [
  "lastActive",
  "name",
  "quizzes",
  "replays",
  "simulations",
  "materials",
] as const;
export type StudentSort = (typeof STUDENT_SORTS)[number];

export const STUDENT_SORT_LABELS: Record<StudentSort, string> = {
  lastActive: "Last active",
  name: "Name (A–Z)",
  quizzes: "Most quiz attempts",
  replays: "Most session replays",
  simulations: "Most simulations",
  materials: "Most material views",
};

export const CONSENT_FILTERS = ["all", "AGREE", "DECLINE", "NONE"] as const;
export type ConsentFilter = (typeof CONSENT_FILTERS)[number];

export const MATCH_MODES = ["any", "all"] as const;
export type MatchMode = (typeof MATCH_MODES)[number];

export const TIMELINE_ORDERS = ["desc", "asc"] as const;
export type TimelineOrder = (typeof TIMELINE_ORDERS)[number];

export const MAX_QUERY_LENGTH = 120;
export const MAX_ID_LENGTH = 64;
export const MAX_SELECTED_QUIZZES = 20;
export const DIRECTORY_DEFAULT_PAGE_SIZE = 25;
export const DIRECTORY_MAX_PAGE_SIZE = 100;
export const TIMELINE_DEFAULT_LIMIT = 100;
export const TIMELINE_MAX_LIMIT = 200;

/** Heuristic tolerance around recording chunk bounds for client/server clock skew. */
export const REPLAY_CORRELATION_TOLERANCE_MS = 60_000;

export function isStudentFeature(value: unknown): value is StudentFeatureKey {
  return (
    typeof value === "string" &&
    (STUDENT_FEATURES as readonly string[]).includes(value)
  );
}

export function isTimelineCategory(value: unknown): value is TimelineCategory {
  return (
    typeof value === "string" &&
    (TIMELINE_CATEGORIES as readonly string[]).includes(value)
  );
}

export function isTimelineSource(value: unknown): value is TimelineSource {
  return (
    typeof value === "string" &&
    (TIMELINE_SOURCES as readonly string[]).includes(value)
  );
}

/** Whether a QuizPracticeAttempt row is a single-question coach/assistant check. */
export function isSingleQuestionPracticeName(
  versionName: string | null | undefined,
): boolean {
  if (!versionName) return false;
  return (
    versionName.endsWith(" (Coach practice)") ||
    versionName.endsWith(" (Study assistant practice)")
  );
}

/** Strip query strings and hash fragments from stored replay paths before display. */
export function sanitizeReplayEntryPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  try {
    const url = new URL(trimmed, "http://localhost");
    return url.pathname || "/";
  } catch {
    return trimmed.split(/[?#]/, 1)[0] || "/";
  }
}

/** Normalize a student 811 ID input (strip leading `#`, spaces, and dashes). */
export function normalizeUgaIdQuery(value: string): string {
  return value
    .trim()
    .replace(/^#/, "")
    .replace(/[\s-]+/g, "");
}

/** Normalize a de-identified study code input (e.g. `S-7K4M2P`). */
export function normalizeStudyCodeQuery(value: string): string {
  return value.trim().toUpperCase();
}

// ─── Parameter parsing (shared by Server Components & API routes) ────────────

export type RawSearchParams =
  URLSearchParams | Record<string, string | string[] | undefined>;

function readAllParamValues(raw: RawSearchParams, key: string): string[] {
  if (raw instanceof URLSearchParams) {
    return raw.getAll(key);
  }
  const value = raw[key];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function readSingleParam(
  raw: RawSearchParams,
  key: string,
  strict: boolean,
): { ok: true; value: string } | { ok: false; error: string } {
  const all = readAllParamValues(raw, key);
  if (strict && all.length > 1) {
    return { ok: false, error: `Duplicate query parameter: ${key}` };
  }
  return { ok: true, value: (all[0] ?? "").trim() };
}

function readCsvList(raw: RawSearchParams, key: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const chunk of readAllParamValues(raw, key)) {
    for (const part of chunk.split(",")) {
      const trimmed = part.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export type StudentDirectoryParams = {
  q: string;
  classId: string;
  quizIds: string[];
  quizMatch: MatchMode;
  features: StudentFeatureKey[];
  featureMatch: MatchMode;
  tagIds: string[];
  tagMatch: MatchMode;
  hasDescription: boolean;
  consent: ConsentFilter;
  excludePromptExempt: boolean;
  sort: StudentSort;
  page: number;
  pageSize: number;
};

export type ParseResult<T> =
  { ok: true; value: T } | { ok: false; error: string };

export function parseStudentDirectoryParams(
  raw: RawSearchParams,
  options: { strict?: boolean } = {},
): ParseResult<StudentDirectoryParams> {
  const strict = options.strict ?? false;

  const qRes = readSingleParam(raw, "q", strict);
  if (!qRes.ok) return qRes;
  const cleanQ = sanitizeSearchQuery(qRes.value);
  if (strict && cleanQ.length > MAX_QUERY_LENGTH) {
    return {
      ok: false,
      error: `Search query must be at most ${MAX_QUERY_LENGTH} characters.`,
    };
  }
  const q = cleanQ.slice(0, MAX_QUERY_LENGTH);

  const classRes = readSingleParam(raw, "classId", strict);
  if (!classRes.ok) return classRes;
  if (strict && classRes.value.length > MAX_ID_LENGTH) {
    return { ok: false, error: "Invalid classId." };
  }
  const classId = classRes.value.slice(0, MAX_ID_LENGTH);

  const rawQuizIds = readCsvList(raw, "quizId");
  if (strict && rawQuizIds.length > MAX_SELECTED_QUIZZES) {
    return {
      ok: false,
      error: `Select at most ${MAX_SELECTED_QUIZZES} quizzes.`,
    };
  }
  if (strict && rawQuizIds.some((id) => id.length > MAX_ID_LENGTH)) {
    return { ok: false, error: "Invalid quizId." };
  }
  const quizIds = rawQuizIds
    .slice(0, MAX_SELECTED_QUIZZES)
    .map((id) => id.slice(0, MAX_ID_LENGTH));

  const quizMatchRes = readSingleParam(raw, "quizMatch", strict);
  if (!quizMatchRes.ok) return quizMatchRes;
  let quizMatch: MatchMode = "any";
  if (quizMatchRes.value) {
    if ((MATCH_MODES as readonly string[]).includes(quizMatchRes.value)) {
      quizMatch = quizMatchRes.value as MatchMode;
    } else if (strict) {
      return { ok: false, error: "quizMatch must be 'any' or 'all'." };
    }
  }

  const rawFeatures = readCsvList(raw, "feature");
  const features: StudentFeatureKey[] = [];
  for (const item of rawFeatures) {
    if (isStudentFeature(item)) {
      features.push(item);
    } else if (strict) {
      return { ok: false, error: `Unknown feature filter: ${item}` };
    }
  }

  const featureMatchRes = readSingleParam(raw, "featureMatch", strict);
  if (!featureMatchRes.ok) return featureMatchRes;
  let featureMatch: MatchMode = "all";
  if (featureMatchRes.value) {
    if ((MATCH_MODES as readonly string[]).includes(featureMatchRes.value)) {
      featureMatch = featureMatchRes.value as MatchMode;
    } else if (strict) {
      return { ok: false, error: "featureMatch must be 'any' or 'all'." };
    }
  }

  const tagIdsRes = parseTagIdList(readAllParamValues(raw, "tagId"), {
    strict,
    maxItems: MAX_SELECTED_TAGS,
  });
  if (!tagIdsRes.ok) return tagIdsRes;
  const tagIds = tagIdsRes.value;

  const tagMatchRes = readSingleParam(raw, "tagMatch", strict);
  if (!tagMatchRes.ok) return tagMatchRes;
  let tagMatch: MatchMode = "any";
  if (tagMatchRes.value) {
    if ((MATCH_MODES as readonly string[]).includes(tagMatchRes.value)) {
      tagMatch = tagMatchRes.value as MatchMode;
    } else if (strict) {
      return { ok: false, error: "tagMatch must be 'any' or 'all'." };
    }
  }

  const hasDescRes = readSingleParam(raw, "hasDescription", strict);
  if (!hasDescRes.ok) return hasDescRes;
  let hasDescription = false;
  if (hasDescRes.value) {
    if (hasDescRes.value === "1" || hasDescRes.value === "true") {
      hasDescription = true;
    } else if (hasDescRes.value === "0" || hasDescRes.value === "false") {
      hasDescription = false;
    } else if (strict) {
      return { ok: false, error: "Invalid hasDescription flag." };
    }
  }

  const consentRes = readSingleParam(raw, "consent", strict);
  if (!consentRes.ok) return consentRes;
  let consent: ConsentFilter = "all";
  if (consentRes.value) {
    if ((CONSENT_FILTERS as readonly string[]).includes(consentRes.value)) {
      consent = consentRes.value as ConsentFilter;
    } else if (strict) {
      return { ok: false, error: "Invalid consent filter." };
    }
  }

  const exemptRes = readSingleParam(raw, "excludePromptExempt", strict);
  if (!exemptRes.ok) return exemptRes;
  let excludePromptExempt = false;
  if (exemptRes.value) {
    if (exemptRes.value === "1" || exemptRes.value === "true") {
      excludePromptExempt = true;
    } else if (exemptRes.value === "0" || exemptRes.value === "false") {
      excludePromptExempt = false;
    } else if (strict) {
      return { ok: false, error: "Invalid excludePromptExempt flag." };
    }
  }

  const sortRes = readSingleParam(raw, "sort", strict);
  if (!sortRes.ok) return sortRes;
  let sort: StudentSort = "lastActive";
  if (sortRes.value) {
    if ((STUDENT_SORTS as readonly string[]).includes(sortRes.value)) {
      sort = sortRes.value as StudentSort;
    } else if (strict) {
      return { ok: false, error: "Invalid sort field." };
    }
  }

  const pageRes = readSingleParam(raw, "page", strict);
  if (!pageRes.ok) return pageRes;
  let page = 1;
  if (pageRes.value) {
    const parsed = Number(pageRes.value);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100_000) {
      page = parsed;
    } else if (strict) {
      return { ok: false, error: "page must be a positive integer." };
    }
  }

  const pageSizeRes = readSingleParam(raw, "pageSize", strict);
  if (!pageSizeRes.ok) return pageSizeRes;
  let pageSize = DIRECTORY_DEFAULT_PAGE_SIZE;
  if (pageSizeRes.value) {
    const parsed = Number(pageSizeRes.value);
    if (
      Number.isSafeInteger(parsed) &&
      parsed >= 1 &&
      parsed <= DIRECTORY_MAX_PAGE_SIZE
    ) {
      pageSize = parsed;
    } else if (strict) {
      return {
        ok: false,
        error: `pageSize must be between 1 and ${DIRECTORY_MAX_PAGE_SIZE}.`,
      };
    }
  }

  return {
    ok: true,
    value: {
      q,
      classId,
      quizIds,
      quizMatch,
      features,
      featureMatch,
      tagIds,
      tagMatch,
      hasDescription,
      consent,
      excludePromptExempt,
      sort,
      page,
      pageSize,
    },
  };
}

export function buildStudentDirectorySearchParams(
  params: Partial<StudentDirectoryParams>,
): URLSearchParams {
  const sp = new URLSearchParams();
  if (params.q?.trim()) sp.set("q", params.q.trim());
  if (params.classId) sp.set("classId", params.classId);
  if (params.quizIds && params.quizIds.length > 0) {
    sp.set("quizId", params.quizIds.join(","));
    if (params.quizMatch && params.quizMatch !== "any") {
      sp.set("quizMatch", params.quizMatch);
    }
  }
  if (params.features && params.features.length > 0) {
    sp.set("feature", params.features.join(","));
    if (params.featureMatch && params.featureMatch !== "all") {
      sp.set("featureMatch", params.featureMatch);
    }
  }
  if (params.tagIds && params.tagIds.length > 0) {
    sp.set("tagId", params.tagIds.join(","));
    if (params.tagMatch && params.tagMatch !== "any") {
      sp.set("tagMatch", params.tagMatch);
    }
  }
  if (params.hasDescription) {
    sp.set("hasDescription", "1");
  }
  if (params.consent && params.consent !== "all") {
    sp.set("consent", params.consent);
  }
  if (params.excludePromptExempt) {
    sp.set("excludePromptExempt", "1");
  }
  if (params.sort && params.sort !== "lastActive") {
    sp.set("sort", params.sort);
  }
  if (params.page && params.page > 1) {
    sp.set("page", String(params.page));
  }
  if (params.pageSize && params.pageSize !== DIRECTORY_DEFAULT_PAGE_SIZE) {
    sp.set("pageSize", String(params.pageSize));
  }
  return sp;
}

// ─── Timeline cursor & parameter parsing ─────────────────────────────────────

export type TimelineCursor = {
  ts: number;
  src: TimelineSource;
  id: string;
};

export function encodeTimelineCursor(cursor: TimelineCursor): string {
  const json = JSON.stringify(cursor);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(json, "utf8").toString("base64url");
  }
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeTimelineCursor(raw: string): TimelineCursor | null {
  if (!raw || raw.length > 256) return null;
  try {
    let json: string;
    if (typeof Buffer !== "undefined") {
      json = Buffer.from(raw, "base64url").toString("utf8");
    } else {
      const padded = raw
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(raw.length / 4) * 4, "=");
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      json = new TextDecoder().decode(bytes);
    }
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    if (
      typeof rec.ts !== "number" ||
      !Number.isSafeInteger(rec.ts) ||
      !isTimelineSource(rec.src) ||
      typeof rec.id !== "string" ||
      rec.id.length === 0 ||
      rec.id.length > MAX_ID_LENGTH
    ) {
      return null;
    }
    return { ts: rec.ts, src: rec.src, id: rec.id };
  } catch {
    return null;
  }
}

export type StudentTimelineParams = {
  categories: TimelineCategory[];
  quizId: string;
  fromMs: number | null;
  toMs: number | null;
  q: string;
  order: TimelineOrder;
  limit: number;
  cursor: TimelineCursor | null;
};

function parseIsoInstant(value: string): number | null {
  if (!value || value.length > 40) return null;
  // Require explicit ISO date-time with timezone offset or Z to avoid locale ambiguity.
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function parseStudentTimelineParams(
  raw: RawSearchParams,
  options: { strict?: boolean } = {},
): ParseResult<StudentTimelineParams> {
  const strict = options.strict ?? false;

  const rawCategories = readCsvList(raw, "category");
  const categories: TimelineCategory[] = [];
  for (const item of rawCategories) {
    if (isTimelineCategory(item)) {
      categories.push(item);
    } else if (strict) {
      return { ok: false, error: `Unknown category filter: ${item}` };
    }
  }

  const quizRes = readSingleParam(raw, "quizId", strict);
  if (!quizRes.ok) return quizRes;
  if (strict && quizRes.value.length > MAX_ID_LENGTH) {
    return { ok: false, error: "Invalid quizId." };
  }
  const quizId = quizRes.value.slice(0, MAX_ID_LENGTH);

  const fromRes = readSingleParam(raw, "from", strict);
  if (!fromRes.ok) return fromRes;
  let fromMs: number | null = null;
  if (fromRes.value) {
    const parsed = parseIsoInstant(fromRes.value);
    if (parsed !== null) fromMs = parsed;
    else if (strict)
      return { ok: false, error: "Invalid 'from' ISO timestamp." };
  }

  const toRes = readSingleParam(raw, "to", strict);
  if (!toRes.ok) return toRes;
  let toMs: number | null = null;
  if (toRes.value) {
    const parsed = parseIsoInstant(toRes.value);
    if (parsed !== null) toMs = parsed;
    else if (strict) return { ok: false, error: "Invalid 'to' ISO timestamp." };
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    if (strict) {
      return {
        ok: false,
        error: "'from' must be earlier than or equal to 'to'.",
      };
    }
    fromMs = null;
    toMs = null;
  }

  const qRes = readSingleParam(raw, "q", strict);
  if (!qRes.ok) return qRes;
  const cleanQ = sanitizeSearchQuery(qRes.value);
  if (strict && cleanQ.length > MAX_QUERY_LENGTH) {
    return {
      ok: false,
      error: `Search query must be at most ${MAX_QUERY_LENGTH} characters.`,
    };
  }
  const q = cleanQ.slice(0, MAX_QUERY_LENGTH);

  const orderRes = readSingleParam(raw, "order", strict);
  if (!orderRes.ok) return orderRes;
  let order: TimelineOrder = "desc";
  if (orderRes.value) {
    if ((TIMELINE_ORDERS as readonly string[]).includes(orderRes.value)) {
      order = orderRes.value as TimelineOrder;
    } else if (strict) {
      return { ok: false, error: "order must be 'desc' or 'asc'." };
    }
  }

  const limitRes = readSingleParam(raw, "limit", strict);
  if (!limitRes.ok) return limitRes;
  let limit = TIMELINE_DEFAULT_LIMIT;
  if (limitRes.value) {
    const parsed = Number(limitRes.value);
    if (
      Number.isSafeInteger(parsed) &&
      parsed >= 1 &&
      parsed <= TIMELINE_MAX_LIMIT
    ) {
      limit = parsed;
    } else if (strict) {
      return {
        ok: false,
        error: `limit must be between 1 and ${TIMELINE_MAX_LIMIT}.`,
      };
    }
  }

  const cursorRes = readSingleParam(raw, "cursor", strict);
  if (!cursorRes.ok) return cursorRes;
  let cursor: TimelineCursor | null = null;
  if (cursorRes.value) {
    const decoded = decodeTimelineCursor(cursorRes.value);
    if (decoded) cursor = decoded;
    else if (strict) return { ok: false, error: "Malformed cursor." };
  }

  return {
    ok: true,
    value: {
      categories,
      quizId,
      fromMs,
      toMs,
      q,
      order,
      limit,
      cursor,
    },
  };
}

// ─── Shared DTOs ─────────────────────────────────────────────────────────────

export type StudentFeatureCounts = Record<StudentFeatureKey, number>;

export type StudentDirectoryItem = {
  studentId: string;
  userId: string;
  firstName: string;
  lastName: string;
  name: string;
  email: string;
  username: string;
  ugaId: string | null;
  ugaIdAmbiguous: boolean;
  studyCode: string | null;
  consentStatus: "AGREE" | "DECLINE" | "NONE";
  consentSupersededAgree: boolean;
  allClassesResearchExcluded: boolean;
  classes: Array<{
    id: string;
    name: string;
    disabled: boolean;
    researchExcluded: boolean;
  }>;
  participatedQuizzes: Array<{ id: string; name: string; deleted: boolean }>;
  participatedQuizCount: number;
  featureCounts: StudentFeatureCounts;
  lastActiveAt: string | null;
  annotation: ResearchAnnotationSummary;
};

export type StudentDirectoryQuizOption = {
  id: string;
  name: string;
  context: string | null;
  deleted: boolean;
  participantCount: number;
};

export type StudentDirectoryClassOption = {
  id: string;
  name: string;
  disabled: boolean;
  researchExcluded: boolean;
};

export type StudentDirectoryResponse = {
  params: StudentDirectoryParams;
  total: number;
  page: number;
  pageSize: number;
  items: StudentDirectoryItem[];
  filters: {
    classes: StudentDirectoryClassOption[];
    quizzes: StudentDirectoryQuizOption[];
    tags: ResearchTagFilterOption[];
  };
};

export type TimelineEventTone =
  "neutral" | "success" | "warning" | "danger" | "info";

export type TimelineEventAction =
  | { kind: "attempt_review"; href: string; label: string }
  | { kind: "replay"; recordingId: string; href: string; label: string }
  | { kind: "coach_drawer"; sessionId: string; label: string }
  | { kind: "transcript_dialog"; conversationId: string; label: string }
  | { kind: "material_link"; href: string; label: string }
  | { kind: "survey_link"; href: string; label: string }
  | { kind: "consent_pdf"; href: string; label: string };

export type TimelineReplayMatch = {
  recordingId: string;
  targetTimestampMs: number;
  approxOffsetMs: number;
  approximate: true;
};

export type TimelineInlineDetails = {
  controls?: Array<{ label: string; count: number }>;
  pagesViewed?: Array<{ page: number; ms: number }>;
  guardrailReasons?: string[];
  guardrailFeedback?: { message: string; status: string } | null;
  replayMeta?: {
    entryPath: string;
    deviceType: string;
    viewportWidth: number;
    viewportHeight: number;
    areas: ReplayArea[];
    eventCount: number;
    byteCount: number;
    chunkCount: number;
  };
};

export type StudentTimelineEvent = {
  eventKey: string;
  id: string;
  source: TimelineSource;
  category: TimelineCategory;
  timestamp: string;
  timestampMs: number;
  endedAt: string | null;
  durationMs: number | null;
  title: string;
  subtitle: string | null;
  classId: string | null;
  className: string | null;
  quizId: string | null;
  quizName: string | null;
  badges: Array<{ label: string; tone: TimelineEventTone }>;
  metrics: Array<{ label: string; value: string }>;
  detailPreview: string | null;
  inlineDetails?: TimelineInlineDetails;
  expandableDetail: {
    source: "survey" | "message" | "quiz_summary";
    eventId: string;
    label: string;
  } | null;
  action: TimelineEventAction | null;
  replayMatch: TimelineReplayMatch | null;
};

export type StudentTimelineProfile = {
  studentId: string;
  userId: string | null;
  isDeletedAccount: boolean;
  name: string;
  email: string | null;
  username: string | null;
  createdAt: string | null;
  ugaId: string | null;
  ugaIdAmbiguous: boolean;
  studyCode: string | null;
  consent: {
    activeFormVersion: string | null;
    status: "AGREE" | "DECLINE" | "NONE";
    supersededAgree: boolean;
    interviewRecordingChoice: string | null;
    latestRecordId: string | null;
    latestSignedAt: string | null;
  };
  allClassesResearchExcluded: boolean;
  classes: Array<{
    id: string;
    name: string;
    joinedAt: string;
    disabled: boolean;
    researchExcluded: boolean;
  }>;
  quizProgress: Array<{
    classId: string;
    className: string;
    quizId: string;
    quizName: string;
    status: string;
    bestScore: number | null;
    manualGrade: number | null;
  }>;
  kpis: {
    totalEvents: number;
    quizzesCompleted: number;
    avgQuizScore: number | null;
    alternativeAttempts: number;
    simulationSessions: number;
    simulationActiveMs: number;
    materialSessions: number;
    materialActiveMs: number;
    sessionRecordings: number;
    recordingDurationMs: number;
    coachSessions: number;
    assistantConversations: number;
    feedbackCount: number;
    surveyCount: number;
  };
  annotation: ResearchAnnotationSummary;
};

export type StudentTimelineQuizOption = {
  id: string;
  name: string;
  deleted: boolean;
};

export type LazyEventDetailPayload =
  | {
      source: "survey";
      items: Array<{ prompt: string; answer: string }>;
    }
  | {
      source: "message";
      subject: string;
      body: string;
      className: string | null;
      channels: string;
    }
  | {
      source: "quiz_summary";
      summary: string | null;
      summaryStatus: string;
      recommendationsCount: number;
    };

export type StudentTimelinePageResponse = {
  studentId: string;
  events: StudentTimelineEvent[];
  /** Metadata for recordings referenced by events on this page (prevents late group jumps). */
  referencedRecordings: Record<string, StudentTimelineEvent>;
  categoryCounts: Record<TimelineCategory, number>;
  totalMatching: number;
  hasMore: boolean;
  nextCursor: string | null;
  quizzes: StudentTimelineQuizOption[];
};

// ─── Approximate replay correlation ──────────────────────────────────────────

export type RecordingWindow = {
  recordingId: string;
  startedAtMs: number;
  lastEventAtMs: number;
  areas: ReplayArea[];
  chunks: Array<{ firstEventAtMs: number; lastEventAtMs: number }>;
};

function preferredAreasForCategory(category: TimelineCategory): ReplayArea[] {
  switch (category) {
    case "quiz_completed":
    case "quiz_in_progress":
    case "quiz_alternative":
      return ["quiz", "post_quiz"];
    case "simulation":
      return ["simulation", "post_quiz"];
    case "material":
      return ["material", "post_quiz"];
    case "coach":
      return ["post_quiz", "quiz"];
    case "feedback":
      return ["post_quiz", "simulation", "material"];
    default:
      return [];
  }
}

function distanceToInterval(ts: number, start: number, end: number): number {
  if (ts >= start && ts <= end) return 0;
  return ts < start ? start - ts : ts - end;
}

/**
 * Matches non-replay events to the most plausible overlapping SessionRecording
 * using actual chunk time ranges (avoiding jumps into upload gaps) and a
 * heuristic clock-skew tolerance. Suppresses ambiguous ties.
 */
export function matchEventToRecording(
  event: Pick<StudentTimelineEvent, "source" | "category" | "timestampMs">,
  windows: readonly RecordingWindow[],
  toleranceMs = REPLAY_CORRELATION_TOLERANCE_MS,
): TimelineReplayMatch | null {
  if (event.source === "replay" || windows.length === 0) return null;

  const preferred = preferredAreasForCategory(event.category);
  type Candidate = {
    window: RecordingWindow;
    exactOverlap: boolean;
    areaRank: number;
    chunkDistance: number;
    approxOffsetMs: number;
  };
  const candidates: Candidate[] = [];

  for (const win of windows) {
    const intervals =
      win.chunks.length > 0
        ? win.chunks
        : [
            {
              firstEventAtMs: win.startedAtMs,
              lastEventAtMs: win.lastEventAtMs,
            },
          ];

    let bestDist = Infinity;
    let bestChunk = intervals[0];
    for (const chunk of intervals) {
      const d = distanceToInterval(
        event.timestampMs,
        chunk.firstEventAtMs,
        chunk.lastEventAtMs,
      );
      if (d < bestDist) {
        bestDist = d;
        bestChunk = chunk;
      }
    }
    if (bestDist > toleranceMs) continue;

    let areaRank = preferred.length;
    for (let i = 0; i < preferred.length; i += 1) {
      if (win.areas.includes(preferred[i])) {
        areaRank = i;
        break;
      }
    }
    const duration = Math.max(0, win.lastEventAtMs - win.startedAtMs);
    // Clamp approximate offset to the matched chunk boundary so jumps never land inside upload gaps.
    const clampedTs = Math.max(
      bestChunk.firstEventAtMs,
      Math.min(bestChunk.lastEventAtMs, event.timestampMs),
    );
    const approxOffsetMs = Math.max(
      0,
      Math.min(duration, clampedTs - win.startedAtMs),
    );
    candidates.push({
      window: win,
      exactOverlap: bestDist === 0,
      areaRank,
      chunkDistance: bestDist,
      approxOffsetMs,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    // Always prefer an exact chunk overlap over a nearby non-overlapping recording.
    if (a.exactOverlap !== b.exactOverlap) return a.exactOverlap ? -1 : 1;
    if (a.areaRank !== b.areaRank) return a.areaRank - b.areaRank;
    if (a.chunkDistance !== b.chunkDistance)
      return a.chunkDistance - b.chunkDistance;
    return a.window.startedAtMs - b.window.startedAtMs;
  });

  if (candidates.length > 1) {
    const [first, second] = candidates;
    // Suppress ambiguous jump when two overlapping recordings look equally likely.
    if (
      first.exactOverlap === second.exactOverlap &&
      first.areaRank === second.areaRank &&
      Math.abs(first.chunkDistance - second.chunkDistance) <= 1_000
    ) {
      return null;
    }
  }

  const chosen = candidates[0];
  return {
    recordingId: chosen.window.recordingId,
    targetTimestampMs: event.timestampMs,
    approxOffsetMs: chosen.approxOffsetMs,
    approximate: true,
  };
}

// ─── Timeline visual grouping & collapsing ───────────────────────────────────

export type TimelineRenderNode =
  | { kind: "event"; event: StudentTimelineEvent }
  | {
      kind: "recording_group";
      recording: StudentTimelineEvent;
      children: TimelineRenderNode[];
      childCount: number;
    }
  | {
      kind: "repeat_run";
      key: string;
      category: TimelineCategory;
      events: StudentTimelineEvent[];
      totalDurationMs: number;
    };

const COLLAPSIBLE_CATEGORIES = new Set<TimelineCategory>([
  "material",
  "simulation",
]);

/**
 * Collapses consecutive runs of >= `threshold` identical-category micro-events
 * (`material` or `simulation`) into one expandable summary row.
 */
export function collapseRepeatRuns(
  events: readonly StudentTimelineEvent[],
  threshold = 4,
): TimelineRenderNode[] {
  const nodes: TimelineRenderNode[] = [];
  let i = 0;
  while (i < events.length) {
    const current = events[i];
    if (!COLLAPSIBLE_CATEGORIES.has(current.category)) {
      nodes.push({ kind: "event", event: current });
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < events.length && events[j].category === current.category) {
      j += 1;
    }
    const runLen = j - i;
    if (runLen >= threshold) {
      const slice = events.slice(i, j);
      const totalDurationMs = slice.reduce(
        (sum, ev) => sum + (ev.durationMs ?? 0),
        0,
      );
      nodes.push({
        kind: "repeat_run",
        // Key by first event only so extending a run on "Load more" preserves open state.
        key: `run:${current.category}:${slice[0].eventKey}`,
        category: current.category,
        events: slice,
        totalDurationMs,
      });
    } else {
      for (let k = i; k < j; k += 1) {
        nodes.push({ kind: "event", event: events[k] });
      }
    }
    i = j;
  }
  return nodes;
}

/**
 * Optionally nests events correlated with a SessionRecording inside that
 * recording's timeline container (when the recording itself is in the day's
 * event list), and collapses long consecutive micro-event runs.
 */
export function buildDayRenderNodes(
  dayEvents: readonly StudentTimelineEvent[],
  options: {
    groupByRecording: boolean;
    collapseThreshold?: number;
    referencedRecordings?: Record<string, StudentTimelineEvent>;
  },
): TimelineRenderNode[] {
  const threshold = options.collapseThreshold ?? 4;
  if (!options.groupByRecording) {
    return collapseRepeatRuns(dayEvents, threshold);
  }

  const recordingsAvailable = new Map<string, StudentTimelineEvent>();
  for (const ev of dayEvents) {
    if (ev.source === "replay") {
      recordingsAvailable.set(ev.id, ev);
    }
  }
  if (options.referencedRecordings) {
    for (const [recId, recEv] of Object.entries(options.referencedRecordings)) {
      if (!recordingsAvailable.has(recId)) {
        recordingsAvailable.set(recId, recEv);
      }
    }
  }
  if (recordingsAvailable.size === 0) {
    return collapseRepeatRuns(dayEvents, threshold);
  }

  const childrenByRecording = new Map<string, StudentTimelineEvent[]>();
  const emittedGroupIds = new Set<string>();
  const rawNodes: TimelineRenderNode[] = [];
  let buffer: StudentTimelineEvent[] = [];

  for (const ev of dayEvents) {
    if (ev.source === "replay") continue;
    const recId = ev.replayMatch?.recordingId;
    if (recId && recordingsAvailable.has(recId)) {
      const list = childrenByRecording.get(recId) ?? [];
      list.push(ev);
      childrenByRecording.set(recId, list);
    }
  }

  const flushBuffer = () => {
    if (buffer.length > 0) {
      rawNodes.push(...collapseRepeatRuns(buffer, threshold));
      buffer = [];
    }
  };

  for (const ev of dayEvents) {
    if (ev.source === "replay") {
      if (emittedGroupIds.has(ev.id)) continue;
      const children = childrenByRecording.get(ev.id) ?? [];
      if (children.length > 0) {
        flushBuffer();
        emittedGroupIds.add(ev.id);
        rawNodes.push({
          kind: "recording_group",
          recording: ev,
          children: collapseRepeatRuns(children, threshold),
          childCount: children.length,
        });
      } else {
        buffer.push(ev);
      }
      continue;
    }

    const recId = ev.replayMatch?.recordingId;
    if (recId && recordingsAvailable.has(recId)) {
      if (!emittedGroupIds.has(recId)) {
        flushBuffer();
        emittedGroupIds.add(recId);
        const children = childrenByRecording.get(recId) ?? [];
        rawNodes.push({
          kind: "recording_group",
          recording: recordingsAvailable.get(recId)!,
          children: collapseRepeatRuns(children, threshold),
          childCount: children.length,
        });
      }
      continue;
    }

    buffer.push(ev);
  }
  flushBuffer();
  return rawNodes;
}

export type TimelineDayGroup = {
  dayKey: string;
  dayLabel: string;
  events: StudentTimelineEvent[];
  countsByCategory: Partial<Record<TimelineCategory, number>>;
};

export function groupTimelineByDay(
  events: readonly StudentTimelineEvent[],
  getDay: (timestampMs: number) => { key: string; label: string },
): TimelineDayGroup[] {
  const groups: TimelineDayGroup[] = [];
  const byKey = new Map<string, TimelineDayGroup>();

  for (const ev of events) {
    const { key, label } = getDay(ev.timestampMs);
    let group = byKey.get(key);
    if (!group) {
      group = {
        dayKey: key,
        dayLabel: label,
        events: [],
        countsByCategory: {},
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.events.push(ev);
    group.countsByCategory[ev.category] =
      (group.countsByCategory[ev.category] ?? 0) + 1;
  }

  return groups;
}

// ─── Plain-language filter summary ───────────────────────────────────────────

export function describeStudentDirectoryFilters(
  params: StudentDirectoryParams,
  total: number,
  lookups: {
    classNames: ReadonlyMap<string, string>;
    quizNames: ReadonlyMap<string, string>;
    tagNames?: ReadonlyMap<string, string>;
  },
): string {
  const clauses: string[] = [];
  if (params.classId) {
    clauses.push(
      `enrolled in ${lookups.classNames.get(params.classId) ?? "selected class"}`,
    );
  }
  if (params.quizIds.length > 0) {
    const names = params.quizIds.map(
      (id) => `"${lookups.quizNames.get(id) ?? "Unknown quiz"}"`,
    );
    const joiner = params.quizMatch === "all" ? " and " : " or ";
    clauses.push(`participated in ${names.join(joiner)}`);
  }
  if (params.features.length > 0) {
    const names = params.features.map((f) => STUDENT_FEATURE_LABELS[f]);
    const qualifier =
      params.features.length === 1
        ? ""
        : params.featureMatch === "all"
          ? "all of "
          : "any of ";
    clauses.push(`used ${qualifier}${names.join(", ")}`);
  }
  if (params.tagIds.length > 0) {
    const names = params.tagIds.map(
      (id) => `"${lookups.tagNames?.get(id) ?? "Unknown tag"}"`,
    );
    const joiner = params.tagMatch === "all" ? " and " : " or ";
    clauses.push(`tagged ${names.join(joiner)}`);
  }
  if (params.hasDescription) {
    clauses.push("have a research description");
  }
  if (params.consent !== "all") {
    const label =
      params.consent === "AGREE"
        ? "agreed to current IRB consent"
        : params.consent === "DECLINE"
          ? "declined current IRB consent"
          : "no response on current IRB consent";
    clauses.push(label);
  }
  if (params.excludePromptExempt) {
    clauses.push("excluding prompt-exempt classes");
  }
  if (params.q) {
    clauses.push(`matching "${params.q}"`);
  }

  const noun = total === 1 ? "student" : "students";
  if (clauses.length === 0) {
    return `${total} ${noun} across all classes`;
  }
  return `${total} ${noun} who ${clauses.join(" · ")}`;
}

// ─── Small UI metadata helpers ───────────────────────────────────────────────

export const CATEGORY_BADGE_CLASSES: Record<TimelineCategory, string> = {
  quiz_completed:
    "bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300",
  quiz_in_progress:
    "bg-sky-500/10 text-sky-700 border-sky-500/25 dark:text-sky-300",
  quiz_alternative:
    "bg-indigo-500/15 text-indigo-700 border-indigo-500/30 dark:text-indigo-300",
  simulation:
    "bg-fuchsia-500/15 text-fuchsia-700 border-fuchsia-500/30 dark:text-fuchsia-300",
  material:
    "bg-teal-500/15 text-teal-700 border-teal-500/30 dark:text-teal-300",
  replay:
    "bg-amber-500/15 text-amber-800 border-amber-500/30 dark:text-amber-300",
  coach:
    "bg-violet-500/15 text-violet-700 border-violet-500/30 dark:text-violet-300",
  assistant:
    "bg-blue-500/15 text-blue-700 border-blue-500/30 dark:text-blue-300",
  feedback:
    "bg-yellow-500/15 text-yellow-800 border-yellow-500/30 dark:text-yellow-300",
  survey:
    "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
  consent:
    "bg-slate-500/15 text-slate-700 border-slate-500/30 dark:text-slate-300",
  enrollment:
    "bg-cyan-500/15 text-cyan-700 border-cyan-500/30 dark:text-cyan-300",
  message:
    "bg-orange-500/15 text-orange-700 border-orange-500/30 dark:text-orange-300",
  guardrail:
    "bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300",
};

export const CATEGORY_DOT_CLASSES: Record<TimelineCategory, string> = {
  quiz_completed: "bg-sky-500",
  quiz_in_progress: "bg-sky-400",
  quiz_alternative: "bg-indigo-500",
  simulation: "bg-fuchsia-500",
  material: "bg-teal-500",
  replay: "bg-amber-500",
  coach: "bg-violet-500",
  assistant: "bg-blue-500",
  feedback: "bg-yellow-500",
  survey: "bg-emerald-500",
  consent: "bg-slate-500",
  enrollment: "bg-cyan-500",
  message: "bg-orange-500",
  guardrail: "bg-rose-500",
};

export function emptyFeatureCounts(): StudentFeatureCounts {
  return {
    quiz_completed: 0,
    quiz_in_progress: 0,
    quiz_alternative: 0,
    simulation: 0,
    material: 0,
    replay: 0,
    coach: 0,
    assistant: 0,
    feedback: 0,
    survey: 0,
  };
}

export function emptyCategoryCounts(): Record<TimelineCategory, number> {
  return {
    ...emptyFeatureCounts(),
    consent: 0,
    enrollment: 0,
    message: 0,
    guardrail: 0,
  };
}
