// Pure half of the research participant pool and its emails: who is in the
// pool, which version of an email each person gets, and the template
// variables. No Prisma / nodemailer imports — src/lib/research-email-server.ts
// is the side-effecting layer, and the admin composer shares this file for its
// live preview.

import { renderTemplate } from "@/lib/email-purposes";
import {
  isInterviewRecordingChoice,
  type InterviewRecordingChoice,
} from "@/lib/consent-fields";
import {
  isSurveyPeriod,
  isSurveyRole,
  parseRequiredQuizIds,
  SURVEY_PERIODS,
  surveyFormLabel,
  type SurveyPeriod,
  type SurveyRole,
} from "@/lib/survey";

/** POOL is the interview invitation to the research pool. */
export const RESEARCH_EMAIL_KINDS = [
  "POOL",
  "POST_SURVEY",
  "COMPENSATION",
] as const;
export type ResearchEmailKind = (typeof RESEARCH_EMAIL_KINDS)[number];

export function isResearchEmailKind(
  value: unknown,
): value is ResearchEmailKind {
  return (
    typeof value === "string" &&
    (RESEARCH_EMAIL_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Who the interview email can reach: people who agreed to an interview on the
 * IRB consent form or the pre-survey, and (DECLINED) students who agreed to the
 * study on the IRB form but chose no interview and never opted in on the
 * pre-survey.
 */
export const POOL_SOURCES = ["IRB", "SURVEY", "DECLINED"] as const;
export type PoolSource = (typeof POOL_SOURCES)[number];

/** The interview email audience before anyone picks recipient groups. */
export const DEFAULT_POOL_SOURCES: readonly PoolSource[] = ["IRB", "SURVEY"];

/**
 * Interview emails come in two versions per role: people who agreed through
 * the IRB consent form get the IRB version (so it can reference their consent
 * level); pre-survey opt-ins get the survey version.
 */
export type EmailVariant = "IRB" | "SURVEY" | "DECLINED";

/** Short, email-friendly wording for the IRB interview-recording choice. */
export const CONSENT_LEVEL_LABELS: Record<InterviewRecordingChoice, string> = {
  VIDEO_AUDIO: "Interview with video and audio recording",
  AUDIO_ONLY: "Interview with audio-only recording",
  TRANSCRIPT_ONLY: "Interview transcribed, no audio or video recording",
  NO_INTERVIEW: "Study participation without an interview",
};

export function consentLevelLabel(choice: string | null | undefined): string {
  return choice && isInterviewRecordingChoice(choice)
    ? CONSENT_LEVEL_LABELS[choice]
    : "";
}

export type PoolEntry = {
  /** userId when the account still exists, otherwise the lowercased email. */
  key: string;
  userId: string | null;
  firstName: string;
  lastName: string;
  name: string;
  /** Where to write: the pre-survey contact email when given, else the account email. */
  email: string;
  role: SurveyRole;
  viaIrb: boolean;
  viaSurvey: boolean;
  /** IRB interview-recording choice; null when not agreed via IRB. */
  consentLevel: InterviewRecordingChoice | null;
  irbAgreedAt: string | null;
  surveyAgreedAt: string | null;
};

export type IrbPoolRow = {
  userId: string | null;
  role: string;
  decision: string;
  interviewRecordingChoice: string | null;
  signerNameSnapshot: string;
  signerEmailSnapshot: string;
  signedAt: Date | string;
  /** Live account fields when the account still exists. */
  user?: { firstName: string; lastName: string; email: string } | null;
};

export type SurveyPoolRow = {
  userId: string | null;
  role: string;
  interviewEmail: string | null;
  nameSnapshot: string;
  emailSnapshot: string;
  submittedAt: Date | string;
  user?: { firstName: string; lastName: string; email: string } | null;
};

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

/**
 * Build the pool from consent records and pre-survey opt-ins.
 *
 * Consent rows must be newest-first: a person's LATEST decision counts, so
 * someone who agreed and later withdrew (a newer DECLINE) is not in the pool
 * through the IRB route. Survey rows are the pre-survey responses that opted
 * in to interview contact (newest first); the newest contact email wins.
 */
export function mergePoolEntries(
  irbRows: readonly IrbPoolRow[],
  surveyRows: readonly SurveyPoolRow[],
): PoolEntry[] {
  const byKey = new Map<string, PoolEntry>();
  const seenIrb = new Set<string>();

  for (const row of irbRows) {
    const key = row.userId ?? row.signerEmailSnapshot.trim().toLowerCase();
    if (!key || seenIrb.has(key)) continue;
    seenIrb.add(key);
    if (row.decision !== "AGREE" || !isSurveyRole(row.role)) continue;
    const name = row.user
      ? { firstName: row.user.firstName, lastName: row.user.lastName }
      : splitName(row.signerNameSnapshot);
    byKey.set(key, {
      key,
      userId: row.userId,
      ...name,
      name: `${name.firstName} ${name.lastName}`.trim(),
      email: row.user?.email ?? row.signerEmailSnapshot,
      role: row.role,
      viaIrb: true,
      viaSurvey: false,
      consentLevel: isInterviewRecordingChoice(row.interviewRecordingChoice)
        ? row.interviewRecordingChoice
        : null,
      irbAgreedAt: iso(row.signedAt),
      surveyAgreedAt: null,
    });
  }

  for (const row of surveyRows) {
    const key = row.userId ?? row.emailSnapshot.trim().toLowerCase();
    if (!key || !isSurveyRole(row.role)) continue;
    const existing = byKey.get(key);
    const contact = row.interviewEmail?.trim() || null;
    if (existing) {
      if (existing.viaSurvey) continue;
      existing.viaSurvey = true;
      existing.surveyAgreedAt = iso(row.submittedAt);
      if (contact) existing.email = contact;
      continue;
    }
    const name = row.user
      ? { firstName: row.user.firstName, lastName: row.user.lastName }
      : splitName(row.nameSnapshot);
    byKey.set(key, {
      key,
      userId: row.userId,
      ...name,
      name: `${name.firstName} ${name.lastName}`.trim(),
      email: contact ?? row.user?.email ?? row.emailSnapshot,
      role: row.role,
      viaIrb: false,
      viaSurvey: true,
      consentLevel: null,
      irbAgreedAt: null,
      surveyAgreedAt: iso(row.submittedAt),
    });
  }

  return [...byKey.values()].sort(
    (a, b) =>
      a.lastName.localeCompare(b.lastName) ||
      a.firstName.localeCompare(b.firstName),
  );
}

export function agreedPlaceLabel(entry: {
  viaIrb: boolean;
  viaSurvey: boolean;
}): string {
  if (entry.viaIrb && entry.viaSurvey)
    return "the IRB consent form and the pre-survey";
  if (entry.viaIrb) return "the IRB consent form";
  if (entry.viaSurvey) return "the pre-survey";
  return "";
}

/**
 * A student who agreed to the study on the IRB consent form but chose no
 * interview there and did not opt in to one on the pre-survey.
 */
export function isDeclinedInterview(entry: {
  role: SurveyRole;
  viaIrb: boolean;
  viaSurvey?: boolean;
  consentLevel?: string | null;
}): boolean {
  return (
    entry.role === "STUDENT" &&
    entry.viaIrb &&
    !entry.viaSurvey &&
    entry.consentLevel === "NO_INTERVIEW"
  );
}

export function variantFor(entry: {
  role: SurveyRole;
  viaIrb: boolean;
  viaSurvey?: boolean;
  consentLevel?: string | null;
}): EmailVariant {
  if (isDeclinedInterview(entry)) return "DECLINED";
  return entry.viaIrb ? "IRB" : "SURVEY";
}

/** IRB consent levels that include an interview. */
export const INTERVIEW_CONSENT_LEVELS = [
  "VIDEO_AUDIO",
  "AUDIO_ONLY",
  "TRANSCRIPT_ONLY",
] as const satisfies readonly InterviewRecordingChoice[];
export type InterviewConsentLevel = (typeof INTERVIEW_CONSENT_LEVELS)[number];

export function isInterviewConsentLevel(
  value: unknown,
): value is InterviewConsentLevel {
  return (INTERVIEW_CONSENT_LEVELS as readonly unknown[]).includes(value);
}

// ─── Versions ────────────────────────────────────────────────────────────────

/**
 * Each email is written separately for students and teachers. The post-survey
 * email has one version per role; the interview email has an IRB and a survey
 * version per role.
 */
export const VERSION_KEYS = {
  POST_SURVEY: ["STUDENT", "TEACHER"],
  COMPENSATION: ["STUDENT"],
  POOL: [
    "STUDENT_IRB",
    "STUDENT_SURVEY",
    "STUDENT_DECLINED",
    "TEACHER_IRB",
    "TEACHER_SURVEY",
  ],
} as const satisfies Record<ResearchEmailKind, readonly string[]>;

export type VersionKey =
  | (typeof VERSION_KEYS.POST_SURVEY)[number]
  | (typeof VERSION_KEYS.POOL)[number];

export type EmailVersion = { subject: string; body: string };
export type ResearchEmailVersions = Partial<Record<VersionKey, EmailVersion>>;

export const VERSION_LABELS: Record<VersionKey, string> = {
  STUDENT: "Student email",
  TEACHER: "Teacher email",
  STUDENT_IRB: "Student · IRB version",
  STUDENT_SURVEY: "Student · survey version",
  STUDENT_DECLINED: "Student · declined-interview version",
  TEACHER_IRB: "Teacher · IRB version",
  TEACHER_SURVEY: "Teacher · survey version",
};

export function isVersionKey(
  kind: ResearchEmailKind,
  value: unknown,
): value is VersionKey {
  return (VERSION_KEYS[kind] as readonly unknown[]).includes(value);
}

/**
 * The versions a send to these roles uses, in display order. For the interview
 * email, `sources` narrows to the versions of the selected recipient groups
 * (default: people who agreed to an interview, without the declined version).
 */
export function versionKeysFor(
  kind: ResearchEmailKind,
  roles: readonly SurveyRole[],
  sources: readonly PoolSource[] = DEFAULT_POOL_SOURCES,
): VersionKey[] {
  return VERSION_KEYS[kind].filter((k) =>
    roles.some(
      (role) =>
        k === role ||
        (kind === "POOL"
          ? sources.some((source) => k === `${role}_${source}`)
          : k.startsWith(`${role}_`)),
    ),
  );
}

/** Which version one recipient gets. */
export function versionKeyFor(
  kind: ResearchEmailKind,
  person: {
    role: SurveyRole;
    viaIrb: boolean;
    viaSurvey?: boolean;
    consentLevel?: string | null;
  },
): VersionKey {
  return kind !== "POOL"
    ? person.role
    : (`${person.role}_${variantFor(person)}` as VersionKey);
}

/** Keep only well-formed versions this kind uses. */
export function parseVersions(
  kind: ResearchEmailKind,
  input: unknown,
): ResearchEmailVersions {
  let raw = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!raw || typeof raw !== "object") return {};
  const out: ResearchEmailVersions = {};
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isVersionKey(kind, key) || !v || typeof v !== "object") continue;
    const { subject, body } = v as Record<string, unknown>;
    out[key] = {
      subject: typeof subject === "string" ? subject : "",
      body: typeof body === "string" ? body : "",
    };
  }
  return out;
}

/**
 * Campaigns scheduled before per-role versions existed kept an IRB and a
 * survey version in columns, keyed on the delivery's "IRB" | "SURVEY"
 * variant. An empty one fell back to the other, so that is kept here.
 */
export function legacyVersions(row: {
  irbSubject: string;
  irbBody: string;
  surveySubject: string;
  surveyBody: string;
}): Record<"IRB" | "SURVEY", EmailVersion> {
  const irb = { subject: row.irbSubject, body: row.irbBody };
  const survey = { subject: row.surveySubject, body: row.surveyBody };
  const pick = (primary: EmailVersion, fallback: EmailVersion) => ({
    subject: primary.subject.trim() ? primary.subject : fallback.subject,
    body: primary.body.trim() ? primary.body : fallback.body,
  });
  return { IRB: pick(irb, survey), SURVEY: pick(survey, irb) };
}

// ─── Audience ────────────────────────────────────────────────────────────────

export type StudentUsageFilter = {
  /** Zero disables the filter. Totals use recorded dwell time across all sessions. */
  minimumSeconds: number;
  materials: boolean;
  simulations: boolean;
  mode: "COMBINED" | "SEPARATE";
};

export function normalizeStudentUsage(input: unknown): StudentUsageFilter {
  const r =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const minimum = r.minimumSeconds;
  const materials = r.materials !== false;
  const simulations = r.simulations !== false;
  return {
    minimumSeconds:
      typeof minimum === "number" && Number.isFinite(minimum)
        ? Math.max(
            0,
            Math.min(Math.floor(minimum), Number.MAX_SAFE_INTEGER / 1000),
          )
        : 0,
    materials: materials || !simulations,
    simulations,
    mode: r.mode === "SEPARATE" ? "SEPARATE" : "COMBINED",
  };
}

/**
 * Who gets the interview email. consentLevels narrows the IRB route (empty
 * means any level that includes an interview); pre-survey opt-ins all agreed
 * to an interview, so it does not apply to them.
 */
export type PoolAudience = {
  roles: SurveyRole[];
  sources: PoolSource[];
  consentLevels: InterviewConsentLevel[];
  /** Emails or user IDs; when non-empty, only these people get the email. */
  people: string[];
  studentUsage?: StudentUsageFilter;
};

/** Who receives a post-survey invitation, before per-person eligibility. */
export const POST_SURVEY_TARGETS = ["ALL", "PRE_COMPLETED", "POOL"] as const;
export type PostSurveyTarget = (typeof POST_SURVEY_TARGETS)[number];

export const POST_SURVEY_TARGET_LABELS: Record<PostSurveyTarget, string> = {
  ALL: "Everyone with an account in the selected roles",
  PRE_COMPLETED: "Only people who completed the pre-survey",
  POOL: "Only the research pool",
};

export type PostSurveyAudience = {
  roles: SurveyRole[];
  target: PostSurveyTarget;
  /**
   * Which study period's post-survey the links open. null (the default, and
   * what campaigns saved before periods existed have) = the lowest period
   * with an enabled form for each role.
   */
  period: SurveyPeriod | null;
  /**
   * Optional student quiz-completion filter: when non-empty, only students who
   * completed at least one selected quiz are emailed (applied in addition to
   * any required quizzes configured on the post-survey form itself).
   */
  quizIds: string[];
  /** Emails or user IDs; when non-empty, only these people get the email. */
  people: string[];
  studentUsage?: StudentUsageFilter;
};

export const COMPENSATION_MATCHES = ["ANY", "ALL"] as const;
export type CompensationMatch = (typeof COMPENSATION_MATCHES)[number];

export type CompensationAudience = {
  /** Always ["STUDENT"] — compensation is for students only. */
  roles: SurveyRole[];
  /** Non-empty; defaults to all study periods. */
  periods: SurveyPeriod[];
  /** ANY = at least one selected period; ALL = every selected period. */
  match: CompensationMatch;
  /** Skip students with a SENT or PENDING compensation delivery. */
  excludePreviouslyEmailed: boolean;
  /** Emails or user IDs; when non-empty, only these people get the email. */
  people: string[];
  studentUsage?: StudentUsageFilter;
};

export function normalizeCompensationAudience(
  input: unknown,
): CompensationAudience {
  const r =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const periods = [
    ...new Set(
      (Array.isArray(r.periods) ? r.periods : []).filter(isSurveyPeriod),
    ),
  ].sort((a, b) => a - b);
  return {
    roles: ["STUDENT"],
    periods: periods.length ? periods : [...SURVEY_PERIODS],
    match: r.match === "ALL" ? "ALL" : "ANY",
    excludePreviouslyEmailed: r.excludePreviouslyEmailed !== false,
    people: parsePeople(r.people),
    studentUsage: normalizeStudentUsage(r.studentUsage),
  };
}

export function normalizeAudience(
  kind: ResearchEmailKind,
  input: unknown,
): PoolAudience | PostSurveyAudience | CompensationAudience {
  switch (kind) {
    case "POOL":
      return normalizePoolAudience(input);
    case "POST_SURVEY":
      return normalizePostSurveyAudience(input);
    case "COMPENSATION":
      return normalizeCompensationAudience(input);
  }
}

/** Completed post-surveys, in study order, suitable for a thank-you sentence. */
export function completedSurveysLabel(periods: number[]): string {
  const labels = [...new Set(periods.filter(isSurveyPeriod))]
    .sort((a, b) => a - b)
    .map((period) => `the ${surveyFormLabel("POST", period)}`);
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

export const MAX_AUDIENCE_PEOPLE = 200;

/**
 * Specific people to send to: emails or user IDs, from an array or free text
 * split on commas, semicolons, and whitespace. Lowercased (emails are stored
 * lowercase and user IDs are lowercase cuids) and de-duplicated.
 */
export function parsePeople(input: unknown): string[] {
  const parts = Array.isArray(input)
    ? input.filter((p): p is string => typeof p === "string")
    : typeof input === "string"
      ? [input]
      : [];
  const out = new Set<string>();
  for (const part of parts)
    for (const token of part.split(/[\s,;]+/)) {
      const value = token.trim().toLowerCase().slice(0, 254);
      if (value) out.add(value);
    }
  return [...out].slice(0, MAX_AUDIENCE_PEOPLE);
}

/**
 * Narrow recipients to the listed people. `accounts` are the users whose id or
 * email appears in `people`, so an account email also reaches someone who gave
 * a different contact email. `unmatched` lists the entries nobody matched.
 */
export function matchPeople<T extends { userId: string | null; email: string }>(
  recipients: readonly T[],
  people: readonly string[],
  accounts: ReadonlyArray<{ id: string; email: string }>,
): { matched: T[]; unmatched: string[] } {
  const userIdsFor = new Map<string, Set<string>>();
  for (const p of people) userIdsFor.set(p, new Set());
  for (const a of accounts)
    for (const key of [a.id, a.email.toLowerCase()])
      userIdsFor.get(key)?.add(a.id);

  const hit = new Set<string>();
  const matched = recipients.filter((r) => {
    const email = r.email.trim().toLowerCase();
    let found = false;
    for (const [p, ids] of userIdsFor)
      if (p === email || (r.userId !== null && ids.has(r.userId))) {
        hit.add(p);
        found = true;
      }
    return found;
  });
  return { matched, unmatched: people.filter((p) => !hit.has(p)) };
}

export function normalizePoolAudience(input: unknown): PoolAudience {
  const r =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const roles = (Array.isArray(r.roles) ? r.roles : []).filter(isSurveyRole);
  const sources = (Array.isArray(r.sources) ? r.sources : []).filter(
    (s): s is PoolSource => (POOL_SOURCES as readonly unknown[]).includes(s),
  );
  const consentLevels = (
    Array.isArray(r.consentLevels) ? r.consentLevels : []
  ).filter(isInterviewConsentLevel);
  return {
    roles: roles.length ? [...new Set(roles)] : ["STUDENT"],
    sources: sources.length
      ? POOL_SOURCES.filter((s) => sources.includes(s))
      : [...DEFAULT_POOL_SOURCES],
    consentLevels: [...new Set(consentLevels)],
    people: parsePeople(r.people),
    studentUsage: normalizeStudentUsage(r.studentUsage),
  };
}

export function normalizePostSurveyAudience(
  input: unknown,
): PostSurveyAudience {
  const r =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const roles = (Array.isArray(r.roles) ? r.roles : []).filter(isSurveyRole);
  const target = (POST_SURVEY_TARGETS as readonly unknown[]).includes(r.target)
    ? (r.target as PostSurveyTarget)
    : "ALL";
  return {
    roles: roles.length ? [...new Set(roles)] : ["STUDENT"],
    target,
    period: isSurveyPeriod(r.period) ? r.period : null,
    quizIds: parseRequiredQuizIds(r.quizIds),
    people: parsePeople(r.people),
    studentUsage: normalizeStudentUsage(r.studentUsage),
  };
}

/**
 * Pool members the interview email reaches: people who agreed to an interview,
 * either on the IRB consent form (a level other than "no interview") or by
 * opting in on the pre-survey, plus — when DECLINED is selected — students who
 * agreed to the study on the IRB form without an interview and never opted in.
 */
export function filterPool(
  entries: readonly PoolEntry[],
  audience: PoolAudience,
): PoolEntry[] {
  return entries.filter((e) => {
    if (!audience.roles.includes(e.role)) return false;
    const viaIrb =
      e.viaIrb &&
      audience.sources.includes("IRB") &&
      isInterviewConsentLevel(e.consentLevel) &&
      (audience.consentLevels.length === 0 ||
        audience.consentLevels.includes(e.consentLevel));
    const viaSurvey = e.viaSurvey && audience.sources.includes("SURVEY");
    const declined =
      audience.sources.includes("DECLINED") && isDeclinedInterview(e);
    return viaIrb || viaSurvey || declined;
  });
}

// ─── Template variables ──────────────────────────────────────────────────────

export const RESEARCH_EMAIL_VARIABLES: ReadonlyArray<{
  name: string;
  description: string;
  kinds: readonly ResearchEmailKind[];
}> = [
  {
    name: "name",
    description: "Full name",
    kinds: ["POOL", "POST_SURVEY", "COMPENSATION"],
  },
  {
    name: "firstName",
    description: "First name",
    kinds: ["POOL", "POST_SURVEY", "COMPENSATION"],
  },
  {
    name: "lastName",
    description: "Last name",
    kinds: ["POOL", "POST_SURVEY", "COMPENSATION"],
  },
  {
    name: "agreedPlace",
    description:
      "Where they agreed: the IRB consent form, the pre-survey, or both",
    kinds: ["POOL"],
  },
  {
    name: "consentLevel",
    description:
      "IRB consent level (blank for people who did not agree via IRB)",
    kinds: ["POOL"],
  },
  {
    name: "role",
    description: "Student or Teacher",
    kinds: ["POOL", "POST_SURVEY", "COMPENSATION"],
  },
  {
    name: "appName",
    description: "Platform name",
    kinds: ["POOL", "POST_SURVEY", "COMPENSATION"],
  },
  {
    name: "completedSurveys",
    description: "Post-surveys they completed",
    kinds: ["COMPENSATION"],
  },
  {
    name: "completedCount",
    description: "Number of post-surveys completed",
    kinds: ["COMPENSATION"],
  },
  {
    name: "surveyLink",
    description: "Personal post-survey link — opens without signing in",
    kinds: ["POST_SURVEY"],
  },
  {
    name: "compensationNotice",
    description:
      "Post-survey compensation notice from the selected student post-survey (blank when no compensation link is set; includes dollar amount when set)",
    kinds: ["POST_SURVEY"],
  },
];

export type RecipientVars = Record<string, string>;

export function recipientVars(
  person: {
    firstName: string;
    lastName: string;
    role: SurveyRole;
    viaIrb: boolean;
    viaSurvey: boolean;
    consentLevel: string | null;
  },
  appName: string,
  extra: Record<string, string> = {},
): RecipientVars {
  return {
    name: `${person.firstName} ${person.lastName}`.trim(),
    firstName: person.firstName,
    lastName: person.lastName,
    agreedPlace: agreedPlaceLabel(person),
    consentLevel: person.viaIrb ? consentLevelLabel(person.consentLevel) : "",
    role: person.role === "TEACHER" ? "Teacher" : "Student",
    appName,
    ...extra,
  };
}

const COMPENSATION_NOTICE_PLACEHOLDER =
  /\{\{\s*(?:compensationNotice|interviewNotice)\s*\}\}/;
const COMPENSATION_NOTICE_LINE =
  /^[ \t]*\{\{\s*(?:compensationNotice|interviewNotice)\s*\}\}[ \t]*\r?\n(?:\r?\n)?/gm;
const SURVEY_LINK_PLACEHOLDER = /\{\{\s*surveyLink\s*\}\}/;

/** Render one recipient's message from the version they get. */
export function renderResearchEmail(
  versions: Partial<Record<string, EmailVersion>>,
  key: string,
  vars: RecipientVars,
): { subject: string; text: string } {
  const version = versions[key] ?? { subject: "", body: "" };
  const notice = (vars.compensationNotice ?? vars.interviewNotice ?? "").trim();
  const hasPlaceholder = COMPENSATION_NOTICE_PLACEHOLDER.test(version.body);
  const renderVars = {
    ...vars,
    compensationNotice: notice,
    interviewNotice: notice,
  };
  let bodyTemplate = version.body;
  if (hasPlaceholder && !notice) {
    // Strip only the standalone {{compensationNotice}} / {{interviewNotice}} line
    // (and one trailing blank line) without disturbing intentional spacing elsewhere.
    bodyTemplate = bodyTemplate.replace(COMPENSATION_NOTICE_LINE, "");
  } else if (!hasPlaceholder && notice) {
    // For legacy saved templates without a placeholder, insert right before
    // the paragraph containing {{surveyLink}} so it stays above any sign-off.
    const linkMatch = SURVEY_LINK_PLACEHOLDER.exec(bodyTemplate);
    if (linkMatch) {
      const before = bodyTemplate.slice(0, linkMatch.index);
      const paraBreak = before.lastIndexOf("\n\n");
      const insertAt = paraBreak === -1 ? 0 : paraBreak + 2;
      bodyTemplate =
        bodyTemplate.slice(0, insertAt) +
        `${notice}\n\n` +
        bodyTemplate.slice(insertAt);
    } else {
      bodyTemplate = bodyTemplate.trimEnd()
        ? `${bodyTemplate.trimEnd()}\n\n${notice}`
        : notice;
    }
  }
  const text = renderTemplate(bodyTemplate, renderVars);
  return {
    subject: renderTemplate(version.subject.trim(), renderVars)
      .replace(/[\r\n]+/g, " ")
      .trim(),
    text,
  };
}

export type ResearchEmailAttachment = {
  id: string;
  name: string;
  size: number;
  contentType: string;
  bucket: string;
  key: string;
};

export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;

export function parseAttachments(
  json: string | null | undefined,
): ResearchEmailAttachment[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (a): a is ResearchEmailAttachment =>
          !!a &&
          typeof a.id === "string" &&
          typeof a.name === "string" &&
          typeof a.size === "number" &&
          typeof a.bucket === "string" &&
          typeof a.key === "string",
      )
      .map((a) => ({
        ...a,
        contentType:
          typeof a.contentType === "string"
            ? a.contentType
            : "application/octet-stream",
      }))
      .slice(0, MAX_ATTACHMENTS);
  } catch {
    return [];
  }
}

const INTERVIEW_BOOKING_LINK =
  "https://bookings.cloud.microsoft/book/AI4TalentStudentInterview@groups.uga.edu/?ismsaljsauthenabled";

const INTERVIEW_SUBJECT =
  "Invitation to share your experience with {{appName}}";

const INTERVIEW_CLOSING = `If you would like to participate, please use the link below to choose a time that works best for you:
${INTERVIEW_BOOKING_LINK}

If none of the available times work for you, please feel free to reply to this email.

Thank you very much for considering our invitation. We truly welcome and appreciate your feedback, and your input would be very valuable in helping us improve {{appName}}.

Best,
AI4Talent Research Team
University of Georgia`;

const POST_SURVEY_LINK = `Your personal survey link (no sign-in needed):
{{surveyLink}}

Please don't forward this link — it is unique to you.`;

/** Starter copy until the admin saves their own; every version is editable. */
export const DEFAULT_RESEARCH_EMAIL_VERSIONS: Record<
  ResearchEmailKind,
  ResearchEmailVersions
> = {
  COMPENSATION: {
    STUDENT: {
      subject: "Thank you for completing the {{appName}} survey — compensation",
      body: `Hi {{firstName}},

Thank you for completing {{completedSurveys}} and for taking part in the {{appName}} research study. We appreciate the time and insights you shared with us.

As a thank-you for your participation, you are eligible for compensation. Please reply to this email to arrange it and confirm the best email address and details for receiving your compensation.

Thank you again for contributing to our research.

Best,
AI4Talent Research Team
University of Georgia`,
    },
  },
  POOL: {
    STUDENT_IRB: {
      subject: INTERVIEW_SUBJECT,
      body: `Hi {{firstName}},

Thank you again for taking part in the {{appName}} research study and for using the platform.

We would greatly appreciate the opportunity to hear more about your experience with {{appName}}. If you are willing, we would be very happy to invite you to participate in an interview and share your thoughts about what worked well, what was challenging, and how we could improve the platform.

The interview is completely optional. There is no obligation to participate, and choosing not to participate will not affect your course or your participation in the study.

${INTERVIEW_CLOSING}`,
    },
    STUDENT_DECLINED: {
      subject: INTERVIEW_SUBJECT,
      body: `Hi {{firstName}},

Thank you again for taking part in the {{appName}} research study and for using the platform.

When you signed the consent form, you chose to take part in the study without an interview, and we fully respect that choice. As the study continues, we wanted to let you know that interview spots are still open in case you would now like to share your thoughts about what worked well, what was challenging, and how we could improve the platform.

The interview is completely optional. If you are not interested, you do not need to do anything, and it will not affect your course or your participation in the study.

${INTERVIEW_CLOSING}`,
    },
    STUDENT_SURVEY: {
      subject: INTERVIEW_SUBJECT,
      body: `Hi {{firstName}},

Thank you for completing the {{appName}} pre-survey and for letting us know you would be open to an interview.

We would greatly appreciate the opportunity to hear more about your experience with {{appName}}. If you are still willing, we would be very happy to invite you to participate in an interview and share your thoughts about what worked well, what was challenging, and how we could improve the platform.

The interview is completely optional. There is no obligation to participate, and choosing not to participate will not affect your course in any way.

${INTERVIEW_CLOSING}`,
    },
    TEACHER_IRB: {
      subject: INTERVIEW_SUBJECT,
      body: `Hi {{firstName}},

Thank you again for taking part in the {{appName}} research study and for using the platform with your students.

We would greatly appreciate the opportunity to hear more about your experience teaching with {{appName}}. If you are willing, we would be very happy to invite you to participate in an interview and share your thoughts about what worked well in your classes, what was challenging, and how we could improve the platform.

The interview is completely optional. There is no obligation to participate, and choosing not to participate will not affect your use of the platform or your participation in the study.

${INTERVIEW_CLOSING}`,
    },
    TEACHER_SURVEY: {
      subject: INTERVIEW_SUBJECT,
      body: `Hi {{firstName}},

Thank you for completing the {{appName}} pre-survey and for letting us know you would be open to an interview.

We would greatly appreciate the opportunity to hear more about your experience teaching with {{appName}}. If you are still willing, we would be very happy to invite you to participate in an interview and share your thoughts about what worked well in your classes, what was challenging, and how we could improve the platform.

The interview is completely optional. There is no obligation to participate, and choosing not to participate will not affect your use of the platform in any way.

${INTERVIEW_CLOSING}`,
    },
  },
  POST_SURVEY: {
    STUDENT: {
      subject: "Please share your experience with {{appName}}",
      body: `Hi {{firstName}},

We'd appreciate a few minutes of your time for a short survey about your experience with {{appName}}. This is for research purposes only, to help us improve the platform.

{{compensationNotice}}

${POST_SURVEY_LINK}`,
    },
    TEACHER: {
      subject: "Please share your experience with {{appName}}",
      body: `Hi {{firstName}},

We'd appreciate a few minutes of your time for a short survey about your experience teaching with {{appName}}. This is for research purposes only, to help us improve the platform.

${POST_SURVEY_LINK}`,
    },
  },
};
