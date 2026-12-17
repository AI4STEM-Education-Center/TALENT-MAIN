// Durable delivery for automatic post-survey completion compensation emails.
// Mirrors src/lib/research-email-server.ts's claim-lease, bounded retry, and
// sweeper backstop pattern so a transient SMTP error or restart never drops a
// student's compensation link.

import { prisma } from "@/lib/prisma";
import {
  getSenderOverride,
  sendEmailToRecipient,
  SmtpNotConfiguredError,
} from "@/lib/email";
import { APP_NAME, renderPurposeMessage } from "@/lib/email-purposes";
import { compensationCompletionEmailContent } from "@/lib/survey";

export const SURVEY_COMP_EMAIL_MAX_ATTEMPTS = 5;
export const SURVEY_COMP_EMAIL_LEASE_MS = 5 * 60_000;
export const SURVEY_COMP_EMAIL_SWEEP_GRACE_MS = 5 * 60_000;
const BACKOFF_SECONDS = [60, 300, 900, 3600];
const MAX_ERROR_LENGTH = 300;

function backoffSecondsFor(attempt: number): number {
  const index = Math.max(1, Math.floor(attempt)) - 1;
  return BACKOFF_SECONDS[Math.min(index, BACKOFF_SECONDS.length - 1)];
}

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return (
    raw.replace(/\s+/g, " ").trim().slice(0, MAX_ERROR_LENGTH) ||
    "Unknown error"
  );
}

function isPermanent(error: unknown): boolean {
  if (error instanceof SmtpNotConfiguredError) return false;
  const code = (error as { responseCode?: unknown } | null)?.responseCode;
  return typeof code === "number" && code >= 500 && code < 600;
}

export type SurveyCompensationEmailOutcome =
  | { status: "SENT" }
  | { status: "SKIPPED"; reason: string }
  | { status: "RETRY"; delaySeconds: number; error: string }
  | { status: "FAILED"; error: string };

export async function deliverSurveyCompensationEmail(
  deliveryId: string,
  now: Date = new Date(),
): Promise<SurveyCompensationEmailOutcome> {
  const leaseCutoff = new Date(now.getTime() - SURVEY_COMP_EMAIL_LEASE_MS);
  const claim = await prisma.surveyCompensationEmailDelivery.updateMany({
    where: {
      id: deliveryId,
      status: "PENDING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    data: { claimedAt: now, attempts: { increment: 1 } },
  });
  if (claim.count === 0) {
    return {
      status: "SKIPPED",
      reason: "already delivered, given up on, or claimed by another worker",
    };
  }

  const delivery = await prisma.surveyCompensationEmailDelivery.findUnique({
    where: { id: deliveryId },
  });
  if (!delivery) {
    return { status: "SKIPPED", reason: "delivery row no longer exists" };
  }

  const content = compensationCompletionEmailContent({
    recipientName: delivery.recipientName,
    appName: APP_NAME,
    surveyLabel: delivery.surveyLabel,
    surveyTitle: delivery.surveyTitle,
    compensationUrl: delivery.compensationUrl,
    compensationCents: delivery.compensationCents,
  });

  try {
    const [override, template] = await Promise.all([
      getSenderOverride("RESEARCH"),
      prisma.researchEmailTemplate.findUnique({
        where: { kind: "POST_SURVEY" },
        select: { replyTo: true },
      }),
    ]);
    const message = renderPurposeMessage(
      "RESEARCH",
      { appName: APP_NAME, subject: content.subject, body: content.text },
      override,
    );
    await sendEmailToRecipient({
      to: delivery.recipient,
      subject: message.subject,
      text: message.text,
      replyTo: template?.replyTo?.trim() || undefined,
      purpose: "RESEARCH",
    });
  } catch (error) {
    const reason = describeError(error);
    const giveUp =
      isPermanent(error) || delivery.attempts >= SURVEY_COMP_EMAIL_MAX_ATTEMPTS;
    if (giveUp) {
      await prisma.surveyCompensationEmailDelivery.update({
        where: { id: delivery.id },
        data: { status: "FAILED", claimedAt: null, lastError: reason },
      });
      return { status: "FAILED", error: reason };
    }
    const delaySeconds = backoffSecondsFor(delivery.attempts);
    await prisma.surveyCompensationEmailDelivery.update({
      where: { id: delivery.id },
      data: {
        claimedAt: null,
        lastError: reason,
        nextAttemptAt: new Date(now.getTime() + delaySeconds * 1000),
      },
    });
    return { status: "RETRY", delaySeconds, error: reason };
  }

  await prisma.surveyCompensationEmailDelivery.update({
    where: { id: delivery.id },
    data: {
      status: "SENT",
      sentAt: now,
      claimedAt: null,
      lastError: null,
    },
  });
  return { status: "SENT" };
}

/** Rows stuck PENDING past their due time with no live claim. */
export async function findStrandedSurveyCompensationEmails(
  limit = 200,
  now: Date = new Date(),
): Promise<string[]> {
  const due = new Date(now.getTime() - SURVEY_COMP_EMAIL_SWEEP_GRACE_MS);
  const leaseCutoff = new Date(now.getTime() - SURVEY_COMP_EMAIL_LEASE_MS);
  const rows = await prisma.surveyCompensationEmailDelivery.findMany({
    where: {
      status: "PENDING",
      attempts: { lt: SURVEY_COMP_EMAIL_MAX_ATTEMPTS },
      nextAttemptAt: { lte: due },
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    select: { id: true },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  return rows.map((r) => r.id);
}

/** Close out rows that exhausted every delivery attempt. */
export async function failExhaustedSurveyCompensationEmails(): Promise<number> {
  const leaseCutoff = new Date(Date.now() - SURVEY_COMP_EMAIL_LEASE_MS);
  const { count } = await prisma.surveyCompensationEmailDelivery.updateMany({
    where: {
      status: "PENDING",
      attempts: { gte: SURVEY_COMP_EMAIL_MAX_ATTEMPTS },
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    data: {
      status: "FAILED",
      claimedAt: null,
      lastError: `Gave up after ${SURVEY_COMP_EMAIL_MAX_ATTEMPTS} delivery attempts`,
    },
  });
  return count;
}
