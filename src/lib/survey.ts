// Pure half of the research-survey feature: the question shape, the one
// normalizer every write goes through (AI extraction, the heuristic PDF-text
// parser, and admin edits alike), answer validation, and the AI schema and
// prompt. No Prisma / SDK imports, so the admin editor, the survey renderer,
// the worker and the unit tests all share it.

export const SURVEY_KINDS = ["PRE", "POST"] as const;
export type SurveyKind = (typeof SURVEY_KINDS)[number];

export const SURVEY_ROLES = ["STUDENT", "TEACHER"] as const;
export type SurveyRole = (typeof SURVEY_ROLES)[number];

export const SURVEY_KIND_LABELS: Record<SurveyKind, string> = {
  PRE: "Pre-survey",
  POST: "Post-survey",
};

export const SURVEY_ROLE_LABELS: Record<SurveyRole, string> = {
  STUDENT: "Student",
  TEACHER: "Teacher",
};

// ─── Study periods ───────────────────────────────────────────────────────────
// The study runs in periods; each closes with its own post-survey. A PRE form
// always belongs to period 1 (it is taken once, on joining the study).

export const SURVEY_PERIODS = [1, 2, 3] as const;
export type SurveyPeriod = (typeof SURVEY_PERIODS)[number];

export const SURVEY_PERIOD_LABELS: Record<SurveyPeriod, string> = {
  1: "Period 1 post-survey",
  2: "Period 2 post-survey",
  3: "Period 3 post-survey",
};

export function isSurveyPeriod(value: unknown): value is SurveyPeriod {
  return (SURVEY_PERIODS as readonly unknown[]).includes(value);
}

/** A period from a number or numeric string; anything else is `fallback`. */
export function parseSurveyPeriod(
  value: unknown,
  fallback: SurveyPeriod = 1,
): SurveyPeriod {
  const n = typeof value === "string" ? Number(value) : value;
  return isSurveyPeriod(n) ? n : fallback;
}

/** The period a form of this kind is stored under: PRE is always period 1. */
export function periodForKind(kind: SurveyKind, period: unknown): SurveyPeriod {
  return kind === "PRE" ? 1 : parseSurveyPeriod(period);
}

/** How a form is named everywhere: "Pre-survey" / "Period 2 post-survey". */
export function surveyFormLabel(kind: string, period: number): string {
  if (kind === "PRE") return SURVEY_KIND_LABELS.PRE;
  return isSurveyPeriod(period)
    ? SURVEY_PERIOD_LABELS[period]
    : SURVEY_KIND_LABELS.POST;
}

export const MAX_REQUIRED_QUIZ_IDS = 100;
export const MAX_INTERVIEW_URL_LENGTH = 2000;
export const MAX_INTERVIEW_COMPENSATION_CENTS = 100_000_000; // $1,000,000

/** Parse a JSON array or string[] of Quiz IDs into deduplicated trimmed strings. */
export function parseRequiredQuizIds(input: unknown): string[] {
  let raw: unknown = input;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed) out.add(trimmed);
    if (out.size >= MAX_REQUIRED_QUIZ_IDS) break;
  }
  return [...out];
}

export type InterviewOffer = {
  url: string;
  /** Whole USD cents (> 0) when compensation is offered, or null when none. */
  compensationCents: number | null;
};

/** Pre-submission metadata safe to show on the survey page (no raw signup URL). */
export type InterviewOfferPreview = {
  compensationCents: number | null;
};

export type NormalizedInterviewOfferResult =
  | { ok: true; url: string | null; compensationCents: number | null }
  | { ok: false; error: string };

/**
 * Validate and normalize the optional interview signup URL + compensation
 * amount configured on a POST survey.
 *
 * - Empty URL clears both fields (no link -> no popup or mention).
 * - URL must be http:// or https://, with no whitespace/control characters or
 *   embedded credentials.
 * - Compensation accepts either `compensationCents` (integer cents) or
 *   `compensationDollars` (number or numeric string like "15" / "15.50").
 *   0 / null / "" means no compensation (and no mention of compensation).
 */
export function normalizeInterviewOffer(input: {
  url?: unknown;
  compensationCents?: unknown;
  compensationDollars?: unknown;
}): NormalizedInterviewOfferResult {
  const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
  if (!rawUrl) {
    return { ok: true, url: null, compensationCents: null };
  }
  if (rawUrl.length > MAX_INTERVIEW_URL_LENGTH) {
    return {
      ok: false,
      error: `Compensation form link must be at most ${MAX_INTERVIEW_URL_LENGTH} characters.`,
    };
  }
  if (/[\s\x00-\x1f\x7f]/.test(rawUrl)) {
    return {
      ok: false,
      error: "Compensation form link cannot contain spaces or line breaks.",
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      error: "Enter a valid http:// or https:// compensation form link.",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "Compensation form link must start with http:// or https://.",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: "Compensation form link cannot include embedded credentials.",
    };
  }
  if (parsed.href.length > MAX_INTERVIEW_URL_LENGTH) {
    return {
      ok: false,
      error: `Compensation form link must be at most ${MAX_INTERVIEW_URL_LENGTH} characters.`,
    };
  }

  let compensationCents: number | null = null;
  if (
    input.compensationCents !== undefined &&
    input.compensationCents !== null &&
    input.compensationCents !== ""
  ) {
    const n =
      typeof input.compensationCents === "number"
        ? input.compensationCents
        : Number(input.compensationCents);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
      return {
        ok: false,
        error: "Enter a valid non-negative compensation amount.",
      };
    }
    if (n > MAX_INTERVIEW_COMPENSATION_CENTS) {
      return {
        ok: false,
        error: "Compensation amount is too large.",
      };
    }
    compensationCents = n > 0 ? n : null;
  } else if (
    input.compensationDollars !== undefined &&
    input.compensationDollars !== null &&
    String(input.compensationDollars).trim() !== ""
  ) {
    const raw = String(input.compensationDollars).trim().replace(/^\$/, "");
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
      return {
        ok: false,
        error: "Enter a valid dollar amount (for example 15 or 15.50).",
      };
    }
    const dollars = Number(raw);
    if (!Number.isFinite(dollars) || dollars < 0) {
      return {
        ok: false,
        error: "Enter a valid non-negative dollar amount.",
      };
    }
    const cents = Math.round(dollars * 100);
    if (cents > MAX_INTERVIEW_COMPENSATION_CENTS) {
      return {
        ok: false,
        error: "Compensation amount is too large.",
      };
    }
    compensationCents = cents > 0 ? cents : null;
  }

  return { ok: true, url: parsed.href, compensationCents };
}

/** Format positive USD cents as "$15" (whole dollars) or "$15.50". */
export function formatUsdFromCents(
  cents: number | null | undefined,
): string | null {
  if (typeof cents !== "number" || !Number.isFinite(cents) || cents <= 0)
    return null;
  const rounded = Math.round(cents);
  if (rounded % 100 === 0) {
    return `$${(rounded / 100).toLocaleString("en-US")}`;
  }
  return `$${(rounded / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/** Extract a safe, validated post-survey compensation offer from a SurveyForm row (student POST only). */
export function interviewOfferFromForm(form: {
  kind: string;
  role: string;
  interviewSignupUrl?: string | null;
  interviewCompensationCents?: number | null;
}): InterviewOffer | null {
  if (
    form.kind !== "POST" ||
    form.role !== "STUDENT" ||
    !form.interviewSignupUrl
  )
    return null;
  const normalized = normalizeInterviewOffer({
    url: form.interviewSignupUrl,
    compensationCents: form.interviewCompensationCents ?? null,
  });
  if (!normalized.ok || !normalized.url) return null;
  return {
    url: normalized.url,
    compensationCents: normalized.compensationCents,
  };
}

/** Pre-submission preview of a form's compensation offer (student POST only; no URL). */
export function interviewOfferPreviewFromForm(form: {
  kind: string;
  role: string;
  interviewSignupUrl?: string | null;
  interviewCompensationCents?: number | null;
}): InterviewOfferPreview | null {
  const offer = interviewOfferFromForm(form);
  if (!offer) return null;
  return { compensationCents: offer.compensationCents };
}

/**
 * Notice shown on the post-survey page before submitting.
 * Rules: no link -> empty string (no compensation, no mention).
 */
export function interviewOfferNoticeText(
  offer: InterviewOfferPreview | InterviewOffer | null | undefined,
): string {
  if (!offer) return "";
  const amount = formatUsdFromCents(offer.compensationCents);
  if (amount) {
    return `After you complete this survey, you will receive a link to the compensation form to claim your ${amount} compensation.`;
  }
  return "After you complete this survey, you will receive a link to the compensation form.";
}

/**
 * Notice included in POST_SURVEY invitation emails.
 * Rules: no link -> empty string (no compensation, no mention).
 */
export function interviewOfferEmailNoticeText(
  offer: InterviewOfferPreview | InterviewOffer | null | undefined,
): string {
  if (!offer) return "";
  const amount = formatUsdFromCents(offer.compensationCents);
  if (amount) {
    return `After completing the survey, you will receive a link to the compensation form to claim your ${amount} compensation.`;
  }
  return "After completing the survey, you will receive a link to the compensation form.";
}

/**
 * Copy for the post-survey completion pop-up (shown only when a compensation
 * form link is set). Only mentions an emailed copy when `emailed` is true.
 */
export function interviewOfferPopupCopy(
  offer: InterviewOffer,
  options: { emailed?: boolean } = {},
): {
  title: string;
  description: string;
  ctaLabel: string;
  amount: string | null;
} {
  const amount = formatUsdFromCents(offer.compensationCents);
  const main = amount
    ? `Please fill out the compensation form using the link below to claim your ${amount} compensation.`
    : "Please fill out the compensation form using the link below.";
  const emailNote = options.emailed
    ? " We have also emailed you a copy of this link in case you need it later."
    : "";
  return {
    title: "Thank you for completing the survey!",
    description: `${main}${emailNote}`,
    ctaLabel: "Open compensation form",
    amount,
  };
}

/**
 * Subject and plain-text body for the automatic post-completion compensation
 * email sent right after a student finishes a post-survey with a link set.
 */
export function compensationCompletionEmailContent(input: {
  recipientName: string;
  appName: string;
  surveyLabel: string;
  surveyTitle: string;
  compensationUrl: string;
  compensationCents: number | null;
}): { subject: string; text: string } {
  const firstName = input.recipientName.trim().split(/\s+/)[0] || "there";
  const amount = formatUsdFromCents(input.compensationCents);
  const subject = amount
    ? `Your ${input.appName} ${amount} post-survey compensation form`
    : `Your ${input.appName} post-survey compensation form`;
  const claimLine = amount
    ? `To claim your ${amount} compensation, please complete the compensation form using the link below:`
    : "Please complete the compensation form using the link below:";
  const text = `Hi ${firstName},

Thank you for completing the ${input.surveyLabel} (${input.surveyTitle}) for ${input.appName}.

${claimLine}
${input.compensationUrl}

If you already submitted the compensation form from the pop-up right after the survey, you do not need to submit it again.

Best,
${input.appName} Research Team`;
  return { subject, text };
}

// ─── Who owes which survey (pure decision logic) ─────────────────────────────

/** The user's latest decision on the ACTIVE consent form, or null for none. */
export type IrbDecision = "AGREE" | "DECLINE" | null;

export type PromptedPostForm = {
  id: string;
  period: number;
  promptStartedAt: Date | null;
  /** Optional Quiz IDs: when non-empty, participant must have completed >= 1. */
  requiredQuizIds?: readonly string[];
};

export type ConsentHistoryEntry = { decision: string; signedAt: Date };

/** What a user's study participation looks like, for post-survey eligibility. */
export type StudyHistory = {
  /** Latest decision on the ACTIVE consent form. */
  decision: IrbDecision;
  /** Their earliest pre-survey response (any pre-survey form for the role). */
  firstPreSubmittedAt: Date | null;
  /** Every consent decision they made for the role, on any form version. */
  consentHistory: readonly ConsentHistoryEntry[];
  /** Distinct Quiz IDs this student has completed (completedAt != null). */
  completedQuizIds?: ReadonlySet<string>;
};

/**
 * Their standing decision at a moment: the latest record signed strictly
 * before it, across consent form versions (ties: the later entry wins, as
 * rows are passed oldest first). null when they hadn't decided yet.
 */
export function decisionAsOf(
  history: readonly ConsentHistoryEntry[],
  at: Date,
): string | null {
  let latest: ConsentHistoryEntry | null = null;
  for (const entry of history) {
    if (entry.signedAt.getTime() >= at.getTime()) continue;
    if (!latest || entry.signedAt.getTime() >= latest.signedAt.getTime())
      latest = entry;
  }
  return latest?.decision ?? null;
}

/**
 * Whether someone belongs to an in-app post-survey's audience (answered or
 * not) — they were in the study during the period it closes:
 *
 * - their standing consent decision when the prompt started was AGREE (so
 *   AGREE → DECLINE before the cutoff → AGREE again doesn't count, and a
 *   decliner who took the optional pre-survey and agrees now doesn't either);
 * - their current decision on the active form is AGREE (still in the study;
 *   also covers a consent version published between periods);
 * - they submitted a pre-survey before the prompt started;
 * - if the form specifies `requiredQuizIds`, they completed at least one of
 *   those quizzes.
 */
export function isPostSurveyEligible(
  history: StudyHistory,
  form: Pick<PromptedPostForm, "promptStartedAt" | "requiredQuizIds">,
): boolean {
  if (history.decision !== "AGREE" || !form.promptStartedAt) return false;
  const start = form.promptStartedAt;
  if (
    history.firstPreSubmittedAt === null ||
    history.firstPreSubmittedAt.getTime() >= start.getTime() ||
    decisionAsOf(history.consentHistory, start) !== "AGREE"
  )
    return false;
  if (form.requiredQuizIds && form.requiredQuizIds.length > 0) {
    const completed = history.completedQuizIds;
    if (
      !completed ||
      !form.requiredQuizIds.some((quizId) => completed.has(quizId))
    )
      return false;
  }
  return true;
}

/**
 * The in-app post-survey a user owes, if any: the lowest-period
 * prompt-enabled form they are eligible for (see isPostSurveyEligible) and
 * have not answered, through the app or an emailed link.
 */
export function pickDuePostSurvey<T extends PromptedPostForm>(
  input: StudyHistory & {
    forms: readonly T[];
    respondedFormIds: ReadonlySet<string>;
  },
): T | null {
  const sorted = [...input.forms].sort((a, b) => a.period - b.period);
  for (const form of sorted) {
    if (input.respondedFormIds.has(form.id)) continue;
    if (isPostSurveyEligible(input, form)) return form;
  }
  return null;
}

/**
 * The re-consent campaign running for a role: it started when the most
 * recent of the currently prompting post-surveys did (null when none is
 * prompting). The form is informational (its period labels the prompt);
 * eligibility runs on the start time, so turning a later period's prompt off
 * never brings back an earlier campaign someone already said no to.
 */
export function repromptCampaign<
  T extends Pick<PromptedPostForm, "id" | "period" | "promptStartedAt">,
>(forms: readonly T[]): { form: T; startedAt: Date } | null {
  let latest: { form: T; startedAt: Date } | null = null;
  for (const form of forms) {
    if (!form.promptStartedAt) continue;
    if (!latest || form.promptStartedAt.getTime() > latest.startedAt.getTime())
      latest = { form, startedAt: form.promptStartedAt };
  }
  return latest;
}

/**
 * Whether a decliner should be asked to reconsider joining the study: their
 * latest decision is a DECLINE made before the campaign started (a DECLINE
 * after it — including in answer to this prompt — is their answer), and they
 * haven't said "No thanks" since it started.
 */
export function shouldRepromptConsent(input: {
  decision: IrbDecision;
  decidedAt: Date | null;
  campaignStart: Date | null;
  lastDismissedAt: Date | null;
}): boolean {
  const { decision, decidedAt, campaignStart, lastDismissedAt } = input;
  if (decision !== "DECLINE" || !decidedAt || !campaignStart) return false;
  if (decidedAt.getTime() >= campaignStart.getTime()) return false;
  return (
    !lastDismissedAt || lastDismissedAt.getTime() < campaignStart.getTime()
  );
}

export type SurveyGateState =
  | { state: "NONE" }
  | { state: "CONSENT_PENDING" }
  | { state: "DUE"; kind: "PRE"; formId: string; mandatory: boolean }
  | {
      state: "DUE";
      kind: "POST";
      formId: string;
      period: SurveyPeriod;
      mandatory: true;
    };

/**
 * What the dashboard SurveyGate shows, in order:
 *
 * 1. Nothing while a consent modal is owed — no decision on the active form
 *    yet, or the re-consent prompt is pending — so the two never stack.
 * 2. The enabled pre-survey: mandatory after an IRB AGREE, otherwise optional
 *    until answered or dismissed.
 * 3. A due in-app post-survey (see pickDuePostSurvey), always mandatory.
 */
export function resolveSurveyGate(
  input: StudyHistory & {
    hasActiveConsentForm: boolean;
    repromptPending: boolean;
    preFormId: string | null;
    preDismissed: boolean;
    postForms: readonly PromptedPostForm[];
    respondedFormIds: ReadonlySet<string>;
  },
): SurveyGateState {
  if (input.repromptPending) return { state: "CONSENT_PENDING" };
  const owesConsent = input.hasActiveConsentForm && input.decision === null;

  if (input.preFormId) {
    if (owesConsent) return { state: "CONSENT_PENDING" };
    const agreed = input.decision === "AGREE";
    if (
      !input.respondedFormIds.has(input.preFormId) &&
      (agreed || !input.preDismissed)
    )
      return {
        state: "DUE",
        kind: "PRE",
        formId: input.preFormId,
        mandatory: agreed,
      };
  }

  const post = pickDuePostSurvey({ ...input, forms: input.postForms });
  if (post)
    return {
      state: "DUE",
      kind: "POST",
      formId: post.id,
      period: parseSurveyPeriod(post.period),
      mandatory: true,
    };
  return { state: "NONE" };
}

export function isSurveyKind(value: unknown): value is SurveyKind {
  return (
    typeof value === "string" &&
    (SURVEY_KINDS as readonly string[]).includes(value)
  );
}

export function isSurveyRole(value: unknown): value is SurveyRole {
  return (
    typeof value === "string" &&
    (SURVEY_ROLES as readonly string[]).includes(value)
  );
}

/**
 * "section" is a heading/instructions block with no answer. "likert" and
 * "single" are one choice from the options (likert renders as a horizontal
 * scale), "multi" is any number of them, "text"/"textarea" are free text.
 */
export const SURVEY_QUESTION_TYPES = [
  "section",
  "likert",
  "single",
  "multi",
  "text",
  "textarea",
] as const;
export type SurveyQuestionType = (typeof SURVEY_QUESTION_TYPES)[number];

export const SURVEY_QUESTION_TYPE_LABELS: Record<SurveyQuestionType, string> = {
  section: "Section heading",
  likert: "Rating scale",
  single: "Single choice",
  multi: "Multiple choice (select all)",
  text: "Short answer",
  textarea: "Long answer",
};

export type SurveyQuestion = {
  id: string;
  type: SurveyQuestionType;
  text: string;
  /** Instructions under the prompt; for a section, its body text. */
  help: string;
  options: string[];
  /**
   * For single/multi choice: label of an extra option that reveals a free-text
   * box ("Other", "Prefer to self-describe"). Empty when there is none. The
   * stored answer is "<label>: <typed text>".
   */
  otherLabel: string;
  required: boolean;
};

export type SurveyAnswers = Record<string, string | string[]>;

export const DEFAULT_LIKERT_SCALE = [
  "Strongly disagree",
  "Disagree",
  "Neutral",
  "Agree",
  "Strongly agree",
];

export const MAX_SURVEY_QUESTIONS = 200;
export const MAX_QUESTION_TEXT = 2000;
export const MAX_OPTION_TEXT = 300;
export const MAX_OPTIONS = 20;
export const MAX_TEXT_ANSWER = 5000;
export const MAX_SOURCE_TEXT = 100_000;

/**
 * Wording for the interview-contact block that closes every pre-survey. It
 * deliberately says nothing about compensation — only that the contact is for
 * research purposes, to improve the platform.
 */
export const INTERVIEW_CONTACT_COPY = {
  heading: "Follow-up interview",
  body: "Would you be willing to be contacted by email about a possible follow-up interview? This is for research purposes only, to help us improve the platform. Agreeing only lets the research team reach out — you can still decline later.",
  checkbox:
    "Yes, the research team may contact me by email about an interview.",
  emailLabel: "Email address we may contact",
} as const;

function isQuestionType(value: unknown): value is SurveyQuestionType {
  return (
    typeof value === "string" &&
    (SURVEY_QUESTION_TYPES as readonly string[]).includes(value)
  );
}

export function questionTakesOptions(type: SurveyQuestionType): boolean {
  return type === "likert" || type === "single" || type === "multi";
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function slugId(index: number): string {
  return `q${index + 1}`;
}

/**
 * Coerce anything (model output, a parsed PDF, an admin's edit) into a clean
 * question list: known types only, capped lengths, choice questions with at
 * least two distinct options, and unique stable ids. A choice question left
 * without enough options degrades to a short answer rather than being dropped,
 * so no prompt silently disappears.
 */
export function normalizeSurveyQuestions(input: unknown): SurveyQuestion[] {
  if (!Array.isArray(input)) return [];
  const used = new Set<string>();
  const out: SurveyQuestion[] = [];

  for (const raw of input.slice(0, MAX_SURVEY_QUESTIONS)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    let type: SurveyQuestionType = isQuestionType(r.type) ? r.type : "text";
    const text = cleanText(r.text, MAX_QUESTION_TEXT);
    const help = cleanText(r.help, MAX_QUESTION_TEXT);
    if (!text && !(type === "section" && help)) continue;

    let options: string[] = [];
    let otherLabel = "";
    if (questionTakesOptions(type)) {
      const seen = new Set<string>();
      for (const opt of Array.isArray(r.options) ? r.options : []) {
        const o = cleanText(opt, MAX_OPTION_TEXT);
        if (o && !seen.has(o.toLowerCase())) {
          seen.add(o.toLowerCase());
          options.push(o);
        }
        if (options.length >= MAX_OPTIONS) break;
      }
      if (type !== "likert") {
        otherLabel = cleanText(r.otherLabel, MAX_OPTION_TEXT);
        options = options.filter(
          (o) => o.toLowerCase() !== otherLabel.toLowerCase(),
        );
      }
      if (options.length + (otherLabel ? 1 : 0) < 2) {
        type = "text";
        options = [];
        otherLabel = "";
      }
    }

    let id =
      typeof r.id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(r.id)
        ? r.id
        : "";
    if (!id || used.has(id)) {
      let n = out.length;
      do id = slugId(n++);
      while (used.has(id));
    }
    used.add(id);

    out.push({
      id,
      type,
      text,
      help,
      options,
      otherLabel,
      required: type === "section" ? false : r.required !== false,
    });
  }
  return out;
}

export function parseSurveyQuestions(
  json: string | null | undefined,
): SurveyQuestion[] {
  if (!json) return [];
  try {
    return normalizeSurveyQuestions(JSON.parse(json));
  } catch {
    return [];
  }
}

/** Whether a submitted choice is the question's "Other" option (with or without text). */
export function isOtherAnswer(q: SurveyQuestion, value: string): boolean {
  return (
    !!q.otherLabel &&
    (value === q.otherLabel || value.startsWith(`${q.otherLabel}: `))
  );
}

function acceptChoice(q: SurveyQuestion, value: string): string | null {
  if (q.options.includes(value)) return value;
  if (isOtherAnswer(q, value)) return value.slice(0, MAX_OPTION_TEXT + 500);
  return null;
}

export type AnswerValidation =
  | { ok: true; answers: SurveyAnswers }
  | { ok: false; error: string; questionId?: string };

/**
 * Check a submission against the form: required questions answered, choices
 * drawn from the question's own options, text capped. Unknown keys are
 * dropped, so the stored answers only ever reference real questions.
 */
export function validateSurveyAnswers(
  questions: readonly SurveyQuestion[],
  raw: unknown,
): AnswerValidation {
  const input =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const answers: SurveyAnswers = {};

  for (const q of questions) {
    if (q.type === "section") continue;
    const value = input[q.id];
    const label = q.text.length > 80 ? `${q.text.slice(0, 77)}…` : q.text;

    if (q.type === "multi") {
      const picked = (Array.isArray(value) ? value : [])
        .filter((v): v is string => typeof v === "string")
        .map((v) => acceptChoice(q, v.trim()))
        .filter((v): v is string => v !== null);
      const unique = [...new Set(picked)];
      if (unique.length === 0) {
        if (q.required)
          return {
            ok: false,
            error: `Please answer: ${label}`,
            questionId: q.id,
          };
        continue;
      }
      answers[q.id] = unique;
      continue;
    }

    const text = typeof value === "string" ? value.trim() : "";
    if (!text) {
      if (q.required)
        return {
          ok: false,
          error: `Please answer: ${label}`,
          questionId: q.id,
        };
      continue;
    }
    if (questionTakesOptions(q.type)) {
      const accepted = acceptChoice(q, text);
      if (accepted === null)
        return {
          ok: false,
          error: `Choose one of the listed options for: ${label}`,
          questionId: q.id,
        };
      answers[q.id] = accepted;
    } else {
      answers[q.id] = text.slice(0, MAX_TEXT_ANSWER);
    }
  }
  return { ok: true, answers };
}

export function formatAnswer(value: string | string[] | undefined): string {
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join("; ") : value;
}

// ─── Heuristic PDF-text parser ───────────────────────────────────────────────
// Used when no AI provider is assigned (and as the instant first draft while
// the AI pass runs). It only has to be good enough for the admin to fix up in
// the editor: numbered prompts become questions, lettered/bulleted lines under
// them become options, and a recognized agreement scale makes a rating scale.

const QUESTION_LINE = /^\s*(?:Q(?:uestion)?\s*)?(\d{1,3})\s*[.):]\s*(.+)$/i;
const BOX = "○◯□☐■●•▪◻⬜❏";
const OPTION_LINE = new RegExp(
  `^\\s*(?:[a-hA-H][.)]|\\(\\s*[a-hA-H]?\\s*\\)|[${BOX}*-]|\\[\\s*\\])\\s*(.+)$`,
);
const BOX_SPLIT = new RegExp(`\\s*[${BOX}]\\s*`);
/** A Likert grid row: the statement followed by (at least three) bare boxes. */
const GRID_ROW = new RegExp(`^(.*?)\\s*(?:[${BOX}]\\s*){3,}[-–]?\\s*$`);
const BLANK_LINE = /^[_\s]{5,}$/;
const OTHER_OPTION =
  /^\s*(other|prefer to self-describe)\b[^_]*?:?\s*_{2,}\s*$/i;
const SECTION_LINE =
  /^\s*(?:(?:[Ss]ection|[Pp]art|SECTION|PART)\s+[A-Z0-9IVX]+\b.*|[A-Z][A-Z0-9 ,&/'()-]{5,80})$/;
const SCALE_WORDS =
  /strongly|disagree|agree|neutral|never|rarely|sometimes|often|always|very|not at all|somewhat|extremely|poor|fair|good|excellent/i;
/** Free-text prompts: questions, and imperatives asking for an explanation. */
function isOpenEnded(text: string): boolean {
  return (
    /\?\s*$/.test(text) ||
    /^(describe|explain|list|please|share|tell|give)\b/i.test(text) ||
    /\b(comments?|suggestions?)\s*:?\s*$/i.test(text)
  );
}

/**
 * A short Title Case line with no closing punctuation reads as a heading
 * ("Feasibility", "Prior Experience with Similar Learning Tools"), not as the
 * wrapped tail of a prompt or option.
 */
function looksLikeHeading(line: string): boolean {
  if (/[.?:,;]$/.test(line) || !/^[A-Z(]/.test(line)) return false;
  const words = line.split(" ").filter((w) => /[A-Za-z]/.test(w));
  if (words.length === 0 || words.length > 10) return false;
  const capped = words.filter((w) => /^[(]?[A-Z0-9]/.test(w)).length;
  return capped / words.length >= 0.6;
}

/** Re-join a parenthetical the PDF wrapped across lines ("(… 5-Strongly" + "Agree)"). */
function joinWrappedParens(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (
      prev !== undefined &&
      (prev.match(/\(/g)?.length ?? 0) > (prev.match(/\)/g)?.length ?? 0)
    ) {
      out[out.length - 1] = `${prev} ${line}`;
    } else {
      out.push(line);
    }
  }
  return out;
}
const NUMERIC_SCALE =
  /(\d)\s*[=–-]\s*([A-Za-z][A-Za-z' ]{1,40}?)(?=\s*(?:,|;|\)|\d\s*[=–-]|$))/g;
const NUMERIC_SCALE_PAREN = /\s*\((?:[^()]*?scale:)?\s*1\s*[=–-][^()]*\)\s*/i;

/** "1 = Strongly disagree, 2 = Disagree … 5 = Strongly agree" → labels. */
export function parseNumericScale(line: string): string[] | null {
  const labels: Array<[number, string]> = [];
  for (const m of line.matchAll(NUMERIC_SCALE)) {
    labels.push([Number(m[1]), m[2].trim()]);
  }
  if (labels.length < 3) return null;
  labels.sort((a, b) => a[0] - b[0]);
  return labels.map(([n, label]) => `${n} - ${label}`);
}

/** "strongly disagree … strongly agree" header over a grid of boxes. */
function gridScale(line: string): string[] | null {
  const m = /^(.*?)\s*strongly\s+disagree\s+strongly\s+agree\s*$/i.exec(line);
  if (!m) return null;
  return ["1 - Strongly disagree", "2", "3", "4", "5 - Strongly agree"];
}

function looksLikeScale(options: string[]): boolean {
  return (
    options.length >= 3 &&
    options.filter((o) => SCALE_WORDS.test(o)).length >= options.length - 1
  );
}

export type ParsedSurvey = {
  title: string;
  description: string;
  questions: SurveyQuestion[];
};

export function parseSurveyText(text: string): ParsedSurvey {
  const lines = joinWrappedParens(
    text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  );

  const drafts: Array<{
    type: SurveyQuestionType;
    text: string;
    help: string;
    options: string[];
  }> = [];
  let title = "";
  const intro: string[] = [];
  let current: (typeof drafts)[number] | null = null;
  let scale: string[] | null = null;
  const otherLabels = new Map<object, string>();

  const finish = () => {
    if (!current) return;
    if (current.type !== "section") {
      if (current.options.length + (otherLabels.has(current) ? 1 : 0) >= 2) {
        current.type = looksLikeScale(current.options) ? "likert" : "single";
        if (/select all|check all|all that apply/i.test(current.text))
          current.type = "multi";
      } else if (scale && !isOpenEnded(current.text)) {
        current.type = "likert";
        current.options = [...scale];
      } else {
        current.type = isOpenEnded(current.text) ? "textarea" : "text";
      }
    }
    drafts.push(current);
    current = null;
  };

  for (const line of lines) {
    if (BLANK_LINE.test(line)) continue;

    // A scale named inside a numbered prompt belongs to that prompt only.
    const q = QUESTION_LINE.exec(line);
    const numericScale = parseNumericScale(line);
    if (numericScale && !q) {
      if (
        current &&
        current.type !== "section" &&
        current.options.length === 0
      ) {
        // The prompt wrapped onto this line: its scale is its own.
        const rest = line.replace(NUMERIC_SCALE_PAREN, " ").trim();
        if (rest && !parseNumericScale(rest))
          current.text = `${current.text} ${rest}`;
        current.type = "likert";
        current.options = numericScale;
        drafts.push(current);
        current = null;
      } else {
        scale = numericScale;
      }
      continue;
    }

    if (q) {
      finish();
      let promptText = q[2];
      const own = numericScale
        ? { type: "likert" as const, options: numericScale }
        : null;
      if (own) promptText = promptText.replace(NUMERIC_SCALE_PAREN, " ").trim();
      current = {
        type: own ? "likert" : "text",
        text: promptText,
        help: "",
        options: own ? [...own.options] : [],
      };
      if (own) {
        drafts.push(current);
        current = null;
      }
      continue;
    }

    const header = gridScale(line);
    if (header) {
      finish();
      scale = header;
      const heading = header && line.replace(/strongly.*$/i, "").trim();
      if (heading)
        drafts.push({ type: "section", text: heading, help: "", options: [] });
      continue;
    }

    const grid = GRID_ROW.exec(line);
    if (grid && scale) {
      const statement = grid[1].trim();
      if (statement) {
        finish();
        drafts.push({
          type: "likert",
          text: statement,
          help: "",
          options: [...scale],
        });
      }
      continue;
    }

    if (current && current.type !== "section" && OTHER_OPTION.test(line)) {
      otherLabels.set(current, line.replace(/[:_\s]+$/, "").trim());
      continue;
    }

    const opt = OPTION_LINE.exec(line);
    if (opt && current && current.type !== "section") {
      for (const part of opt[1].split(BOX_SPLIT)) {
        const clean = part.trim();
        if (!clean) continue;
        if (/_{2,}/.test(clean)) {
          otherLabels.set(current, clean.replace(/[:_\s]+$/, "").trim());
        } else {
          current.options.push(clean);
        }
      }
      continue;
    }

    const questionComplete =
      current !== null &&
      current.type !== "section" &&
      (current.options.length > 0 || /[.?:)]$/.test(current.text));
    if (
      (SECTION_LINE.test(line) && !/[?]$/.test(line)) ||
      ((questionComplete || !current) && looksLikeHeading(line))
    ) {
      finish();
      if (!title && drafts.length === 0) {
        title = line;
        continue;
      }
      current = { type: "section", text: line, help: "", options: [] };
      continue;
    }

    if (!title && drafts.length === 0 && !current) {
      title = line;
      continue;
    }

    if (current) {
      // A wrapped prompt continues until options start; after that, stray
      // lines are instructions.
      if (current.type === "section") {
        current.help = current.help ? `${current.help} ${line}` : line;
      } else if (current.options.length === 0 && !current.text.endsWith("?")) {
        current.text = `${current.text} ${line}`;
      } else if (current.options.length > 0) {
        current.options[current.options.length - 1] += ` ${line}`;
      } else {
        current.help = current.help ? `${current.help} ${line}` : line;
      }
    } else if (drafts.length === 0) {
      intro.push(line);
    }
  }
  finish();

  return {
    title: title.slice(0, 200),
    description: intro.join(" ").slice(0, MAX_QUESTION_TEXT),
    questions: normalizeSurveyQuestions(
      drafts.map((d) => ({
        ...d,
        otherLabel: otherLabels.get(d) ?? "",
        required: d.type !== "textarea",
      })),
    ),
  };
}

// ─── AI extraction ───────────────────────────────────────────────────────────

export const SURVEY_EXTRACTION_SCHEMA = {
  name: "survey_extraction",
  strict: true,
  schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      description: { type: "string" },
      questions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: [...SURVEY_QUESTION_TYPES] },
            text: { type: "string" },
            help: { type: "string" },
            options: { type: "array", items: { type: "string" } },
            other_label: { type: "string" },
            required: { type: "boolean" },
          },
          required: [
            "type",
            "text",
            "help",
            "options",
            "other_label",
            "required",
          ],
          additionalProperties: false,
        },
      },
    },
    required: ["title", "description", "questions"],
    additionalProperties: false,
  },
} as const;

export function buildSurveyExtractionPrompt(sourceText: string): string {
  return `You convert a research survey, given as text extracted from a PDF, into structured questions for an online form.

Rules:
- Keep every question, in order, with its wording unchanged. Do not invent, merge or drop questions.
- Use "section" for headings or instruction blocks (put the instructions in "help", leave "options" empty).
- Use "likert" for agreement/frequency/quality rating scales. When a grid of statements shares one scale, emit one "likert" question per statement, each repeating the full scale as its options, lowest to highest.
- Use "single" for pick-one lists, "multi" when the respondent may select several ("select all that apply").
- Use "text" for short free answers (a name, a number, one line) and "textarea" for open-ended explanations.
- Options are the answer labels only, without their letters or checkbox glyphs. Keep a scale's numbers in the label when only some points are named (e.g. "1 - Strongly disagree", "2", "3", "4", "5 - Strongly agree").
- When a choice list has a write-in option ("Other ____", "Prefer to self-describe: ____"), put its label (without the blank) in "other_label" and leave it out of "options"; otherwise "other_label" is "".
- A write-in box marked "does not apply" means the question is optional.
- Set "required" to false for optional or open-ended comment questions, true otherwise.
- Omit any consent-to-contact, signature, or interview sign-up block: the platform adds its own.
- "title" is the survey's title; "description" is its introduction (may be empty).

Survey text:
"""
${sourceText.slice(0, MAX_SOURCE_TEXT)}
"""`;
}

export function normalizeExtractedSurvey(input: unknown): ParsedSurvey {
  const r =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  return {
    title: cleanText(r.title, 200),
    description: cleanText(r.description, MAX_QUESTION_TEXT),
    questions: normalizeSurveyQuestions(
      (Array.isArray(r.questions) ? r.questions : []).map((q) =>
        q && typeof q === "object"
          ? {
              ...(q as Record<string, unknown>),
              otherLabel: (q as Record<string, unknown>).other_label,
            }
          : q,
      ),
    ),
  };
}
