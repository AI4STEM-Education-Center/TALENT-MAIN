/**
 * CSV builders for the admin survey-response and research-pool exports —
 * analysis extracts (one named header row, one line per response/person), not
 * gradebook files. Pure: routes hand in rows they have already authorized.
 */

import {
  formatAnswer,
  formatUsdFromCents,
  surveyFormLabel,
  type SurveyAnswers,
  type SurveyQuestion,
} from "@/lib/survey";
import {
  agreedPlaceLabel,
  consentLevelLabel,
  type PoolEntry,
} from "@/lib/research-email";

/**
 * RFC 4180 quoting plus the formula-injection guard used by the other CSV
 * builders: respondents type free text, and a cell starting with =, +, - or @
 * would run as a formula in Excel/Sheets.
 */
function csvField(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `\t${value}` : value;
  return /[",\r\n\t]/.test(guarded)
    ? `"${guarded.replaceAll('"', '""')}"`
    : guarded;
}

function csvRow(fields: readonly string[]): string {
  return fields.map(csvField).join(",");
}

function csvTimestamp(value: Date | string | null): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

export type SurveyResponseExportRow = {
  id: string;
  submittedAt: Date | string;
  role: string;
  source: string;
  nameSnapshot: string;
  emailSnapshot: string;
  userId: string | null;
  irbAgreed: boolean;
  interviewOptIn: boolean;
  interviewEmail: string | null;
  answers: SurveyAnswers;
};

function questionHeader(q: SurveyQuestion, index: number): string {
  const text = q.text.replace(/\s+/g, " ").trim();
  return `Q${index + 1}: ${text.length > 120 ? `${text.slice(0, 117)}…` : text}`;
}

/**
 * One line per response; one column per answerable question, in form order.
 * `form` (when given) adds the survey and study-period columns, so files from
 * different study-period post-surveys stay distinguishable once merged.
 */
export function buildSurveyResponsesCsv(
  questions: readonly SurveyQuestion[],
  rows: readonly SurveyResponseExportRow[],
  options: {
    includeInterview: boolean;
    form?: { kind: string; period: number };
  },
): string {
  const answerable = questions.filter((q) => q.type !== "section");
  const form = options.form;
  const header = [
    "Response ID",
    "Submitted At (UTC)",
    ...(form ? ["Survey", "Study Period"] : []),
    "Role",
    "Source",
    "Name",
    "Email",
    "User ID",
    "IRB Agreed",
    ...(options.includeInterview
      ? ["Interview Contact OK", "Interview Contact Email"]
      : []),
    ...answerable.map(questionHeader),
  ];
  const lines = [csvRow(header)];
  for (const r of rows) {
    lines.push(
      csvRow([
        r.id,
        csvTimestamp(r.submittedAt),
        ...(form
          ? [surveyFormLabel(form.kind, form.period), String(form.period)]
          : []),
        r.role,
        r.source === "LINK" ? "Email link" : "Signed in",
        r.nameSnapshot,
        r.emailSnapshot,
        r.userId ?? "",
        r.irbAgreed ? "Yes" : "No",
        ...(options.includeInterview
          ? [r.interviewOptIn ? "Yes" : "No", r.interviewEmail ?? ""]
          : []),
        ...answerable.map((q) => formatAnswer(r.answers[q.id])),
      ]),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function buildPoolCsv(entries: readonly PoolEntry[]): string {
  const lines = [
    csvRow([
      "Name",
      "First Name",
      "Last Name",
      "Email",
      "Role",
      "Agreed Via",
      "IRB Consent Level",
      "IRB Agreed At (UTC)",
      "Pre-survey Opt-in At (UTC)",
      "User ID",
    ]),
  ];
  for (const e of entries) {
    lines.push(
      csvRow([
        e.name,
        e.firstName,
        e.lastName,
        e.email,
        e.role,
        agreedPlaceLabel(e),
        consentLevelLabel(e.consentLevel),
        csvTimestamp(e.irbAgreedAt),
        csvTimestamp(e.surveyAgreedAt),
        e.userId ?? "",
      ]),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export type CompensationVerificationRow = {
  responseId: string;
  submittedAt: Date | string;
  source: string;
  userId: string | null;
  studentName: string;
  firstName: string;
  lastName: string;
  accountEmail: string;
  submittedEmail: string;
  ugaId: string;
  classes: string[];
  period: number;
  surveyTitle: string;
  formCompensationCents: number | null;
  formCompensationUrl: string | null;
  completedRequiredQuizzes: string[];
  hasRequiredQuizFilter: boolean;
  compensationEmailStatus: string | null;
  compensationEmailSentAt: Date | string | null;
  emailedCompensationUrl: string | null;
  irbAgreed: boolean;
};

/**
 * One row per completed student post-survey submission, for verifying
 * eligibility against the external compensation form.
 */
export function buildCompensationVerificationCsv(
  rows: readonly CompensationVerificationRow[],
): string {
  const lines = [
    csvRow([
      "Student Name",
      "First Name",
      "Last Name",
      "Account Email",
      "Submitted Email",
      "User ID",
      "UGA ID",
      "Classes",
      "Study Period",
      "Survey",
      "Survey Title",
      "Form Compensation Amount",
      "Form Compensation Link",
      "Submitted At (UTC)",
      "Source",
      "Completed Required Quizzes",
      "Compensation Email Status",
      "Compensation Email Sent At (UTC)",
      "Emailed Compensation Link",
      "IRB Agreed",
      "Response ID",
    ]),
  ];
  for (const r of rows) {
    const emailStatus =
      r.compensationEmailStatus === "SENT"
        ? "Sent"
        : r.compensationEmailStatus === "PENDING"
          ? "Pending"
          : r.compensationEmailStatus === "FAILED"
            ? "Failed"
            : r.formCompensationUrl
              ? "Not sent"
              : "No link configured";
    lines.push(
      csvRow([
        r.studentName,
        r.firstName,
        r.lastName,
        r.accountEmail,
        r.submittedEmail,
        r.userId ?? "",
        r.ugaId,
        r.classes.join("; "),
        String(r.period),
        surveyFormLabel("POST", r.period),
        r.surveyTitle,
        formatUsdFromCents(r.formCompensationCents) ?? "",
        r.formCompensationUrl ?? "",
        csvTimestamp(r.submittedAt),
        r.source === "LINK" ? "Email link" : "Signed in",
        r.hasRequiredQuizFilter ? r.completedRequiredQuizzes.join("; ") : "N/A",
        emailStatus,
        csvTimestamp(r.compensationEmailSentAt),
        r.emailedCompensationUrl ?? "",
        r.irbAgreed ? "Yes" : "No",
        r.responseId,
      ]),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function csvFilename(base: string, now: Date = new Date()): string {
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || "export"}_${now.toISOString().slice(0, 10)}.csv`;
}
