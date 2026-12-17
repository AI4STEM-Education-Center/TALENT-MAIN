import { NextRequest, NextResponse } from "next/server";
import { requireResearchEmailApi } from "@/lib/admin-access";
import { appOrigin } from "@/lib/app-url";
import {
  getSenderOverride,
  sendEmailToRecipient,
  SmtpNotConfiguredError,
} from "@/lib/email";
import {
  APP_NAME,
  isEmailAddress,
  renderPurposeMessage,
} from "@/lib/email-purposes";
import { getS3Object } from "@/lib/storage";
import {
  completedSurveysLabel,
  normalizePostSurveyAudience,
  renderResearchEmail,
  VERSION_LABELS,
  type VersionKey,
} from "@/lib/research-email";
import { parseResearchEmailInput } from "@/lib/research-email-input";
import {
  interviewOfferEmailNoticeText,
  interviewOfferFromForm,
  SURVEY_PERIODS,
  type SurveyRole,
} from "@/lib/survey";
import { getEnabledSurveyForm } from "@/lib/survey-server";
import { errorMessage } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * POST /api/admin/research-email/test { ...email, to } — send every version the
 * selected roles use to one address, with sample values, exactly as a
 * recipient would get them (reply-to and attachments included).
 */
export async function POST(req: NextRequest) {
  const limited = rateLimit(req, "research-email-test", 10, 60_000);
  if (limited) return limited;
  const session = await requireResearchEmailApi();
  if (session instanceof Response) return session;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!isEmailAddress(to))
    return NextResponse.json(
      { error: "Enter a valid test address." },
      { status: 400 },
    );
  const parsed = parseResearchEmailInput(body, true);
  if (!parsed.ok)
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  const email = parsed.value;

  const postInterviewNoticeByRole: Partial<Record<SurveyRole, string>> = {};
  if (email.kind === "POST_SURVEY") {
    const postAudience = normalizePostSurveyAudience(
      JSON.parse(email.audience),
    );
    await Promise.all(
      (["STUDENT", "TEACHER"] as const).map(async (role) => {
        const form = await getEnabledSurveyForm(
          "POST",
          role,
          postAudience.period ?? undefined,
        );
        postInterviewNoticeByRole[role] = form
          ? interviewOfferEmailNoticeText(interviewOfferFromForm(form))
          : "";
      }),
    );
  }

  const sample = {
    name: `${session.user.firstName} ${session.user.lastName}`.trim(),
    firstName: session.user.firstName,
    lastName: session.user.lastName,
    appName: APP_NAME,
    ...(email.kind === "COMPENSATION"
      ? {
          completedSurveys: completedSurveysLabel([...SURVEY_PERIODS]),
          completedCount: String(SURVEY_PERIODS.length),
        }
      : {}),
    surveyLink: `${appOrigin(req)}/survey/example-link`,
  };
  const varsFor = (key: VersionKey): Record<string, string> => {
    const role: SurveyRole = key.startsWith("TEACHER") ? "TEACHER" : "STUDENT";
    return {
      ...sample,
      role: role === "TEACHER" ? "Teacher" : "Student",
      ...(email.kind === "POST_SURVEY"
        ? {
            compensationNotice: postInterviewNoticeByRole[role] ?? "",
            interviewNotice: postInterviewNoticeByRole[role] ?? "",
          }
        : {}),
      ...(key.endsWith("_SURVEY")
        ? { agreedPlace: "the pre-survey", consentLevel: "" }
        : {
            agreedPlace: "the IRB consent form",
            consentLevel: "Interview with audio-only recording",
          }),
    };
  };

  try {
    const [override, attachments] = await Promise.all([
      getSenderOverride("RESEARCH"),
      Promise.all(
        email.attachments.map(async (a) => {
          const obj = await getS3Object(a.bucket, a.key);
          return {
            filename: a.name,
            content: Buffer.from(obj.body),
            contentType: a.contentType,
          };
        }),
      ),
    ]);
    for (const key of email.sendKeys) {
      const content = renderResearchEmail(email.versions, key, varsFor(key));
      const message = renderPurposeMessage(
        "RESEARCH",
        { appName: APP_NAME, subject: content.subject, body: content.text },
        override,
      );
      await sendEmailToRecipient({
        to,
        subject: `[Test — ${VERSION_LABELS[key]}] ${message.subject}`,
        text: message.text,
        replyTo: email.replyTo || undefined,
        purpose: "RESEARCH",
        attachments,
      });
    }
  } catch (error) {
    const status = error instanceof SmtpNotConfiguredError ? 409 : 502;
    return NextResponse.json({ error: errorMessage(error) }, { status });
  }
  return NextResponse.json({ ok: true });
}
