import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { isEmailAddress } from "@/lib/email-purposes";
import { interviewOfferFromForm, surveyFormLabel } from "@/lib/survey";
import { enqueueSurveyCompensationEmails } from "@/lib/queue";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

/**
 * POST /api/admin/surveys/:id/compensation-emails/backfill
 * Idempotently queues post-completion compensation emails for any existing
 * student responses on this POST form that do not yet have a delivery row
 * (for example, students who submitted before the compensation link or email
 * feature was enabled). `responseId @unique` guarantees no duplicates.
 */
export async function POST(_req: NextRequest, { params }: Params) {
  const [session, { id }] = await Promise.all([requireAdminApi(), params]);
  if (session instanceof Response) return session;

  const form = await prisma.surveyForm.findUnique({ where: { id } });
  if (!form)
    return NextResponse.json({ error: "Survey not found." }, { status: 404 });
  if (form.kind !== "POST" || form.role !== "STUDENT") {
    return NextResponse.json(
      { error: "Compensation emails apply only to student post-surveys." },
      { status: 400 },
    );
  }
  const offer = interviewOfferFromForm(form);
  if (!offer) {
    return NextResponse.json(
      { error: "Set a compensation form link on this survey first." },
      { status: 400 },
    );
  }

  const missing = await prisma.surveyResponse.findMany({
    where: {
      formId: form.id,
      kind: "POST",
      role: "STUDENT",
      compensationEmail: null,
    },
    select: {
      id: true,
      userId: true,
      nameSnapshot: true,
      emailSnapshot: true,
      user: { select: { email: true, firstName: true, lastName: true } },
    },
  });

  const label = surveyFormLabel(form.kind, form.period);
  const queuedIds: string[] = [];
  let skippedInvalidEmail = 0;

  for (const r of missing) {
    const email = (r.user?.email ?? r.emailSnapshot).trim().slice(0, 254);
    if (!isEmailAddress(email)) {
      skippedInvalidEmail++;
      continue;
    }
    const name = r.user
      ? `${r.user.firstName} ${r.user.lastName}`.trim() || r.nameSnapshot
      : r.nameSnapshot;
    try {
      const created = await prisma.surveyCompensationEmailDelivery.create({
        data: {
          responseId: r.id,
          formId: form.id,
          userId: r.userId,
          recipient: email,
          recipientName: name.slice(0, 200),
          surveyLabel: label,
          surveyTitle: form.title.slice(0, 200),
          compensationUrl: offer.url,
          compensationCents: offer.compensationCents,
        },
        select: { id: true },
      });
      queuedIds.push(created.id);
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
    }
  }

  if (queuedIds.length > 0) {
    try {
      enqueueSurveyCompensationEmails(queuedIds);
    } catch (err) {
      console.warn(
        "[Survey] Failed to enqueue backfilled compensation emails (will be swept):",
        err instanceof Error ? err.message : err,
      );
    }
  }

  return NextResponse.json({
    ok: true,
    queued: queuedIds.length,
    skippedInvalidEmail,
  });
}
