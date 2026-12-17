// Side-effecting half of the research pool and its emails: loading the pool,
// turning a due campaign into per-recipient delivery rows, and delivering one
// row. Delivery mirrors src/lib/consent-email.ts — a durable row per recipient,
// a claim lease so duplicate jobs never double-send, bounded retries, and a
// sweeper backstop for lost jobs. Everything runs in the background worker.

import { researchParticipantWhere } from "@/lib/research-exclusion";
import { prisma } from "@/lib/prisma";
import {
  getSenderOverride,
  sendEmailToRecipient,
  SmtpNotConfiguredError,
  type EmailAttachment,
} from "@/lib/email";
import {
  APP_NAME,
  isEmailAddress,
  renderPurposeMessage,
} from "@/lib/email-purposes";
import { getS3Object } from "@/lib/storage";
import {
  completedSurveysLabel,
  filterPool,
  isResearchEmailKind,
  legacyVersions,
  matchPeople,
  mergePoolEntries,
  normalizeCompensationAudience,
  normalizeStudentUsage,
  normalizePoolAudience,
  normalizePostSurveyAudience,
  parseAttachments,
  parsePeople,
  parseVersions,
  recipientVars,
  renderResearchEmail,
  versionKeyFor,
  type PoolEntry,
  type RecipientVars,
  type VersionKey,
} from "@/lib/research-email";
import {
  interviewOfferEmailNoticeText,
  interviewOfferFromForm,
  isSurveyPeriod,
  parseRequiredQuizIds,
  surveyFormLabel,
  type InterviewOffer,
  type SurveyRole,
} from "@/lib/survey";
import { getEnabledSurveyForm, newSurveyToken } from "@/lib/survey-server";
import { enqueueResearchEmails } from "@/lib/queue";

export const RESEARCH_EMAIL_MAX_ATTEMPTS = 5;
export const RESEARCH_EMAIL_LEASE_MS = 5 * 60_000;
export const RESEARCH_EMAIL_SWEEP_GRACE_MS = 5 * 60_000;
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

// ─── Pool ────────────────────────────────────────────────────────────────────

/**
 * Everyone who agreed to be contacted: an AGREE as their latest IRB consent
 * decision, or an interview opt-in on the pre-survey. Computed on read, so a
 * later withdrawal (a newer DECLINE) takes someone out without bookkeeping.
 */
export async function loadResearchPool(): Promise<PoolEntry[]> {
  const userSelect = {
    select: { firstName: true, lastName: true, email: true },
  } as const;
  const [consent, optIns] = await Promise.all([
    prisma.consentRecord.findMany({
      orderBy: [{ signedAt: "desc" }, { id: "desc" }],
      select: {
        userId: true,
        role: true,
        decision: true,
        interviewRecordingChoice: true,
        signerNameSnapshot: true,
        signerEmailSnapshot: true,
        signedAt: true,
        user: userSelect,
      },
    }),
    prisma.surveyResponse.findMany({
      where: { kind: "PRE", interviewOptIn: true },
      orderBy: { submittedAt: "desc" },
      select: {
        userId: true,
        role: true,
        interviewEmail: true,
        nameSnapshot: true,
        emailSnapshot: true,
        submittedAt: true,
        user: userSelect,
      },
    }),
  ]);
  return mergePoolEntries(consent, optIns);
}

// ─── Recipients ──────────────────────────────────────────────────────────────

export type PlannedRecipient = {
  userId: string | null;
  email: string;
  /** The campaign version this person gets. */
  variant: VersionKey;
  vars: RecipientVars;
  /** POST_SURVEY only: the form this person's link opens. */
  formId?: string;
  name: string;
};

/** POST_SURVEY only: the form each role's links open, for the composer. */
export type PlannedSurveyForm = {
  role: SurveyRole;
  formId: string;
  period: number;
  title: string;
  requiredQuizIds: string[];
  interviewOffer: InterviewOffer | null;
};

type RecipientPlan = {
  recipients: PlannedRecipient[];
  skipped: string[];
  forms?: PlannedSurveyForm[];
};

function dedupeByEmail(list: PlannedRecipient[]): PlannedRecipient[] {
  const seen = new Set<string>();
  return list.filter((r) => {
    const key = r.email.trim().toLowerCase();
    if (!isEmailAddress(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function planPoolRecipients(
  audienceJson: string,
): Promise<RecipientPlan> {
  const audience = normalizePoolAudience(safeJson(audienceJson));
  const pool = filterPool(await loadResearchPool(), audience);
  return {
    recipients: dedupeByEmail(
      pool.map((entry) => ({
        userId: entry.userId,
        email: entry.email,
        name: entry.name,
        variant: versionKeyFor("POOL", entry),
        vars: recipientVars(entry, APP_NAME),
      })),
    ),
    skipped: [],
  };
}

/**
 * Post-survey recipients: the selected roles, narrowed by target, minus anyone
 * who already submitted that role's enabled post-survey for the chosen study
 * period (so a reminder campaign never nags people who are done). With no
 * period chosen, each role's lowest enabled period is used. Links are minted
 * later, at materialization, so each carries its own token.
 */
async function planPostSurveyRecipients(
  audienceJson: string,
): Promise<RecipientPlan> {
  const audience = normalizePostSurveyAudience(safeJson(audienceJson));
  const pool = await loadResearchPool();
  const poolByUser = new Map(
    pool.filter((p) => p.userId).map((p) => [p.userId as string, p]),
  );
  const skipped: string[] = [];
  const recipients: PlannedRecipient[] = [];
  const forms: PlannedSurveyForm[] = [];

  for (const role of audience.roles) {
    const form = await getEnabledSurveyForm(
      "POST",
      role,
      audience.period ?? undefined,
    );
    if (!form) {
      const which = audience.period
        ? surveyFormLabel("POST", audience.period).toLowerCase()
        : "post-survey";
      skipped.push(
        `No ${role === "TEACHER" ? "teacher" : "student"} ${which} is enabled, so ${role === "TEACHER" ? "teachers" : "students"} were skipped.`,
      );
      continue;
    }
    const formQuizIds =
      role === "STUDENT" ? parseRequiredQuizIds(form.requiredQuizIds) : [];
    const audienceQuizIds = role === "STUDENT" ? audience.quizIds : [];
    const unionQuizIds = [...new Set([...formQuizIds, ...audienceQuizIds])];
    const interviewOffer = interviewOfferFromForm(form);
    const interviewNotice = interviewOfferEmailNoticeText(interviewOffer);
    forms.push({
      role,
      formId: form.id,
      period: form.period,
      title: form.title,
      requiredQuizIds: formQuizIds,
      interviewOffer,
    });

    const [users, done, preDone, existingQuizzes] = await Promise.all([
      prisma.user.findMany({
        where: researchParticipantWhere(role),
        select: { id: true, firstName: true, lastName: true, email: true },
      }),
      prisma.surveyResponse.findMany({
        where: { formId: form.id, userId: { not: null } },
        select: { userId: true },
      }),
      audience.target === "PRE_COMPLETED"
        ? prisma.surveyResponse.findMany({
            where: { kind: "PRE", role, userId: { not: null } },
            select: { userId: true },
          })
        : Promise.resolve([]),
      role === "STUDENT" && formQuizIds.length > 0
        ? prisma.quiz.findMany({
            where: { id: { in: formQuizIds } },
            select: { id: true },
          })
        : Promise.resolve([]),
    ]);
    if (role === "STUDENT" && formQuizIds.length > existingQuizzes.length) {
      const missingCount = formQuizIds.length - existingQuizzes.length;
      skipped.push(
        `${missingCount} required ${missingCount === 1 ? "quiz" : "quizzes"} on “${form.title}” no longer ${missingCount === 1 ? "exists" : "exist"} and will not match any student.`,
      );
    }
    const finished = new Set(done.map((d) => d.userId));
    const completedPre = new Set(preDone.map((d) => d.userId));

    const completedQuizzesByUser = new Map<string, Set<string>>();
    if (role === "STUDENT" && unionQuizIds.length > 0) {
      const candidateUserIds = users
        .filter((u) => {
          if (finished.has(u.id)) return false;
          if (audience.target === "POOL" && !poolByUser.has(u.id)) return false;
          if (audience.target === "PRE_COMPLETED" && !completedPre.has(u.id))
            return false;
          return true;
        })
        .map((u) => u.id);
      const CHUNK = 500;
      for (let i = 0; i < candidateUserIds.length; i += CHUNK) {
        const chunk = candidateUserIds.slice(i, i + CHUNK);
        const attempts = await prisma.quizAttempt.findMany({
          where: {
            completedAt: { not: null },
            quizId: { in: unionQuizIds },
            student: { userId: { in: chunk } },
          },
          select: {
            quizId: true,
            student: { select: { userId: true } },
          },
          distinct: ["studentId", "quizId"],
        });
        for (const attempt of attempts) {
          if (!attempt.quizId) continue;
          const uid = attempt.student.userId;
          let set = completedQuizzesByUser.get(uid);
          if (!set) {
            set = new Set<string>();
            completedQuizzesByUser.set(uid, set);
          }
          set.add(attempt.quizId);
        }
      }
    }

    let skippedByQuiz = 0;
    for (const user of users) {
      if (finished.has(user.id)) continue;
      const entry = poolByUser.get(user.id);
      if (audience.target === "POOL" && !entry) continue;
      if (audience.target === "PRE_COMPLETED" && !completedPre.has(user.id))
        continue;
      if (formQuizIds.length > 0 || audienceQuizIds.length > 0) {
        const completed = completedQuizzesByUser.get(user.id);
        const passesForm =
          formQuizIds.length === 0 ||
          formQuizIds.some((qid) => completed?.has(qid));
        const passesAudience =
          audienceQuizIds.length === 0 ||
          audienceQuizIds.some((qid) => completed?.has(qid));
        if (!passesForm || !passesAudience) {
          skippedByQuiz++;
          continue;
        }
      }
      const person = {
        firstName: user.firstName,
        lastName: user.lastName,
        role: role as SurveyRole,
        viaIrb: entry?.viaIrb ?? false,
        viaSurvey: entry?.viaSurvey ?? false,
        consentLevel: entry?.consentLevel ?? null,
      };
      recipients.push({
        userId: user.id,
        email: entry?.email ?? user.email,
        name: `${user.firstName} ${user.lastName}`.trim(),
        variant: versionKeyFor("POST_SURVEY", person),
        vars: recipientVars(person, APP_NAME, {
          compensationNotice: interviewNotice,
          interviewNotice,
        }),
        formId: form.id,
      });
    }
    if (skippedByQuiz > 0) {
      skipped.push(
        `${skippedByQuiz} ${skippedByQuiz === 1 ? "student was" : "students were"} skipped because they have not completed a required quiz.`,
      );
    }
  }
  return { recipients: dedupeByEmail(recipients), skipped, forms };
}

/** Completed post-surveys count even when the original form is no longer enabled. */
export async function planCompensationRecipients(
  audienceJson: string,
): Promise<RecipientPlan> {
  const audience = normalizeCompensationAudience(safeJson(audienceJson));
  const rows = await prisma.surveyResponse.findMany({
    where: { kind: "POST", role: "STUDENT" },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    select: {
      userId: true,
      emailSnapshot: true,
      nameSnapshot: true,
      form: { select: { period: true } },
      user: { select: { email: true, firstName: true, lastName: true } },
    },
  });
  type Person = {
    row: (typeof rows)[number];
    periods: Set<number>;
  };
  const people = new Set<Person>();
  const byUser = new Map<string, Person>();
  const byEmail = new Map<string, Set<Person>>();
  // Collect every live account's aliases first, so accountless history cannot
  // bridge distinct user IDs or attach before the current email owner is known.
  const orderedRows = [
    ...rows.filter((row) => row.userId !== null),
    ...rows.filter((row) => row.userId === null),
  ];
  for (const row of orderedRows) {
    if (!isSurveyPeriod(row.form.period)) continue;
    const snapshotEmail = row.emailSnapshot.trim().toLowerCase();
    const emails = new Set(
      [snapshotEmail, row.user?.email.trim().toLowerCase() ?? ""].filter(
        Boolean,
      ),
    );
    if (!row.userId && !emails.size) continue;
    const matches = [...(byEmail.get(snapshotEmail) ?? [])];
    const existing = row.userId
      ? byUser.get(row.userId)
      : (matches.find((person) =>
          emails.has(person.row.user?.email.trim().toLowerCase() ?? ""),
        ) ?? matches[0]);
    const person = existing ?? {
      row,
      periods: new Set<number>(),
    };
    person.periods.add(row.form.period);
    if (row.userId) byUser.set(row.userId, person);
    for (const email of emails) {
      const aliases = byEmail.get(email) ?? new Set<Person>();
      aliases.add(person);
      byEmail.set(email, aliases);
    }
    people.add(person);
  }
  const candidates: PlannedRecipient[] = [];
  for (const { row, periods } of people.values()) {
    const matches =
      audience.match === "ALL"
        ? audience.periods.every((period) => periods.has(period))
        : audience.periods.some((period) => periods.has(period));
    if (!matches) continue;
    const [firstName = "", ...lastName] = row.nameSnapshot.trim().split(/\s+/);
    const person = {
      firstName: row.user?.firstName ?? firstName,
      lastName: row.user?.lastName ?? lastName.join(" "),
      role: "STUDENT" as const,
      viaIrb: false,
      viaSurvey: false,
      consentLevel: null,
    };
    candidates.push({
      userId: row.userId,
      email: row.user?.email ?? row.emailSnapshot,
      name: `${person.firstName} ${person.lastName}`.trim(),
      variant: versionKeyFor("COMPENSATION", person),
      vars: recipientVars(person, APP_NAME, {
        completedSurveys: completedSurveysLabel([...periods]),
        completedCount: String(periods.size),
      }),
    });
  }
  // Compare normalized addresses in memory: SQLite does not support Prisma's
  // case-insensitive string-filter mode, and historical snapshots may use capitals.
  const previous = audience.excludePreviouslyEmailed
    ? await prisma.researchEmailDelivery.findMany({
        where: {
          campaign: { kind: "COMPENSATION" },
          OR: [
            { status: "SENT" },
            { status: "PENDING", campaign: { status: { not: "CANCELLED" } } },
          ],
        },
        select: { userId: true, recipient: true },
      })
    : [];
  const emailedUsers = new Set(
    previous.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  const emailedAddresses = new Set(
    previous.map((row) => row.recipient.trim().toLowerCase()),
  );
  let skipped = 0;
  const recipients = dedupeByEmail(candidates).filter((person) => {
    if (
      (person.userId && emailedUsers.has(person.userId)) ||
      emailedAddresses.has(person.email.trim().toLowerCase())
    ) {
      skipped++;
      return false;
    }
    return true;
  });
  return {
    recipients,
    skipped: skipped
      ? [
          `${skipped} ${skipped === 1 ? "student was" : "students were"} skipped because an earlier compensation email already reached them or is pending.`,
        ]
      : [],
    forms: [],
  };
}

function safeJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return {};
  }
}

/**
 * Who a campaign reaches: everyone matching the filters, narrowed to the
 * listed people when the audience names any. Listed people still have to fit
 * the filters, so naming someone never bypasses interview consent or sends a
 * second post-survey link to someone who already finished.
 */
async function planRecipients(
  kind: string,
  audienceJson: string,
): Promise<RecipientPlan> {
  const plan =
    kind === "COMPENSATION"
      ? await planCompensationRecipients(audienceJson)
      : kind === "POST_SURVEY"
        ? await planPostSurveyRecipients(audienceJson)
        : await planPoolRecipients(audienceJson);
  const usage = normalizeStudentUsage(
    (safeJson(audienceJson) as { studentUsage?: unknown } | null)?.studentUsage,
  );
  if (usage.minimumSeconds > 0) {
    const students = plan.recipients.filter((r) =>
      r.variant.startsWith("STUDENT"),
    );
    const userIds = students.flatMap((r) => (r.userId ? [r.userId] : []));
    // Usage sessions are keyed by the Student profile id, not the User id.
    const profiles = userIds.length
      ? await prisma.student.findMany({
          where: { userId: { in: userIds } },
          select: { id: true, userId: true },
        })
      : [];
    const userIdByStudentId = new Map(profiles.map((p) => [p.id, p.userId]));
    const ids = profiles.map((p) => p.id);
    const where = { studentId: { in: ids } };
    const [materials, simulations] = await Promise.all([
      usage.materials && ids.length
        ? prisma.learningResourceSession.groupBy({
            by: ["studentId"],
            where,
            _sum: { dwellMs: true },
          })
        : [],
      usage.simulations && ids.length
        ? prisma.simulationSession.groupBy({
            by: ["studentId"],
            where,
            _sum: { dwellMs: true },
          })
        : [],
    ]);
    const materialMs = new Map(
      materials.map((r) => [
        userIdByStudentId.get(r.studentId),
        r._sum.dwellMs ?? 0,
      ]),
    );
    const simulationMs = new Map(
      simulations.map((r) => [
        userIdByStudentId.get(r.studentId),
        r._sum.dwellMs ?? 0,
      ]),
    );
    const minimumMs = usage.minimumSeconds * 1000;
    const before = plan.recipients.length;
    plan.recipients = plan.recipients.filter((r) => {
      if (!r.variant.startsWith("STUDENT")) return true;
      const totals = [
        ...(usage.materials
          ? [r.userId ? (materialMs.get(r.userId) ?? 0) : 0]
          : []),
        ...(usage.simulations
          ? [r.userId ? (simulationMs.get(r.userId) ?? 0) : 0]
          : []),
      ];
      return usage.mode === "SEPARATE"
        ? totals.every((ms) => ms >= minimumMs)
        : totals.reduce((sum, ms) => sum + ms, 0) >= minimumMs;
    });
    const excluded = before - plan.recipients.length;
    if (excluded)
      plan.skipped.push(
        `${excluded} ${excluded === 1 ? "student was" : "students were"} skipped for having less than ${usage.minimumSeconds} seconds of recorded usage (${usage.mode === "COMBINED" ? "combined" : "in each selected category"}).`,
      );
  }
  const people = parsePeople(
    (safeJson(audienceJson) as { people?: unknown } | null)?.people,
  );
  if (people.length === 0) return plan;

  const accounts = await prisma.user.findMany({
    where: { OR: [{ id: { in: people } }, { email: { in: people } }] },
    select: { id: true, email: true },
  });
  const { matched, unmatched } = matchPeople(plan.recipients, people, accounts);
  const why =
    kind === "COMPENSATION"
      ? "no completed post-survey in the selected periods, or already emailed"
      : kind === "POST_SURVEY"
        ? "no account in the selected roles, outside the selected group, hasn't completed a required quiz, or already submitted the post-survey"
        : "not in the interview pool for the selected roles and agreement routes";
  return {
    ...plan,
    recipients: matched,
    skipped: unmatched.length
      ? [...plan.skipped, `Not sent to ${unmatched.join(", ")} (${why}).`]
      : plan.skipped,
  };
}

/** Who a campaign would reach right now — for the composer's recipient count. */
export async function previewRecipients(
  kind: string,
  audienceJson: string,
): Promise<RecipientPlan> {
  return planRecipients(kind, audienceJson);
}

// ─── Campaigns ───────────────────────────────────────────────────────────────

/**
 * Claim campaigns whose time has come (SCHEDULED → SENDING) and write one
 * delivery row per recipient. The status flip is a compare-and-set, so two
 * workers can't both expand the same campaign. Returns the delivery ids to
 * enqueue.
 */
export async function materializeDueCampaigns(
  now: Date = new Date(),
): Promise<string[]> {
  const due = await prisma.researchEmailCampaign.findMany({
    where: { status: "SCHEDULED", scheduledAt: { lte: now } },
    select: { id: true },
    orderBy: { scheduledAt: "asc" },
    take: 20,
  });

  const deliveryIds: string[] = [];
  for (const { id } of due) {
    const claimed = await prisma.researchEmailCampaign.updateMany({
      where: { id, status: "SCHEDULED" },
      data: { status: "SENDING", startedAt: now },
    });
    if (claimed.count === 0) continue;

    try {
      deliveryIds.push(...(await materializeCampaign(id)));
    } catch (error) {
      await prisma.researchEmailCampaign.update({
        where: { id },
        data: {
          status: "FAILED",
          completedAt: new Date(),
          error: describeError(error),
        },
      });
    }
  }
  return deliveryIds;
}

async function materializeCampaign(campaignId: string): Promise<string[]> {
  const campaign = await prisma.researchEmailCampaign.findUniqueOrThrow({
    where: { id: campaignId },
  });
  const plan = await planRecipients(campaign.kind, campaign.audience);

  const origin = campaign.appOrigin.replace(/\/+$/, "");
  const ids = await prisma.$transaction(async (tx) => {
    const created: string[] = [];
    for (const r of plan.recipients) {
      const vars = { ...r.vars };
      if (campaign.kind === "POST_SURVEY" && r.formId) {
        const { token, tokenHash } = newSurveyToken();
        await tx.surveyInvite.create({
          data: {
            tokenHash,
            formId: r.formId,
            userId: r.userId,
            email: r.email,
            name: r.name,
            campaignId,
          },
        });
        vars.surveyLink = `${origin}/survey/${token}`;
      }
      const row = await tx.researchEmailDelivery.create({
        data: {
          campaignId,
          userId: r.userId,
          recipient: r.email,
          variant: r.variant,
          vars: JSON.stringify(vars),
        },
        select: { id: true },
      });
      created.push(row.id);
    }
    return created;
  });

  await prisma.researchEmailCampaign.update({
    where: { id: campaignId },
    data: {
      error: plan.skipped.length ? plan.skipped.join(" ") : null,
      ...(ids.length === 0 ? { status: "SENT", completedAt: new Date() } : {}),
    },
  });
  return ids;
}

/** Mark a SENDING campaign SENT once none of its deliveries are still pending. */
async function completeCampaignIfDone(campaignId: string): Promise<void> {
  const pending = await prisma.researchEmailDelivery.count({
    where: { campaignId, status: "PENDING" },
  });
  if (pending > 0) return;
  await prisma.researchEmailCampaign.updateMany({
    where: { id: campaignId, status: "SENDING" },
    data: { status: "SENT", completedAt: new Date() },
  });
}

// ─── Delivery ────────────────────────────────────────────────────────────────

async function loadAttachments(json: string): Promise<EmailAttachment[]> {
  const list = parseAttachments(json);
  return Promise.all(
    list.map(async (a) => {
      const obj = await getS3Object(a.bucket, a.key);
      return {
        filename: a.name,
        content: Buffer.from(obj.body),
        contentType: a.contentType || obj.contentType,
      };
    }),
  );
}

export type ResearchEmailOutcome =
  | { status: "SENT" }
  | { status: "SKIPPED"; reason: string }
  | { status: "RETRY"; delaySeconds: number; error: string }
  | { status: "FAILED"; error: string };

export async function deliverResearchEmail(
  deliveryId: string,
  now: Date = new Date(),
): Promise<ResearchEmailOutcome> {
  const leaseCutoff = new Date(now.getTime() - RESEARCH_EMAIL_LEASE_MS);
  const claim = await prisma.researchEmailDelivery.updateMany({
    where: {
      id: deliveryId,
      status: "PENDING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    data: { claimedAt: now, attempts: { increment: 1 } },
  });
  if (claim.count === 0)
    return {
      status: "SKIPPED",
      reason: "already delivered, given up on, or claimed by another worker",
    };

  const delivery = await prisma.researchEmailDelivery.findUnique({
    where: { id: deliveryId },
    include: { campaign: true },
  });
  if (!delivery)
    return { status: "SKIPPED", reason: "delivery row no longer exists" };

  const { campaign } = delivery;
  if (campaign.status === "CANCELLED") {
    await prisma.researchEmailDelivery.update({
      where: { id: delivery.id },
      data: { status: "FAILED", claimedAt: null, lastError: "Cancelled" },
    });
    return { status: "SKIPPED", reason: "campaign cancelled" };
  }

  const vars = safeJson(delivery.vars) as RecipientVars;
  const versions = isResearchEmailKind(campaign.kind)
    ? parseVersions(campaign.kind, campaign.versions)
    : {};
  const content = renderResearchEmail(
    Object.keys(versions).length ? versions : legacyVersions(campaign),
    delivery.variant,
    vars,
  );

  try {
    // The admin's RESEARCH wrapper (Email / SMTP page) goes around the
    // composed message — by default it passes it through unchanged.
    const message = renderPurposeMessage(
      "RESEARCH",
      { appName: APP_NAME, subject: content.subject, body: content.text },
      await getSenderOverride("RESEARCH"),
    );
    const attachments = await loadAttachments(campaign.attachments);
    await sendEmailToRecipient({
      to: delivery.recipient,
      subject: message.subject,
      text: message.text,
      replyTo: campaign.replyTo || undefined,
      purpose: "RESEARCH",
      attachments,
    });
  } catch (error) {
    const reason = describeError(error);
    const giveUp =
      isPermanent(error) || delivery.attempts >= RESEARCH_EMAIL_MAX_ATTEMPTS;
    if (giveUp) {
      await prisma.researchEmailDelivery.update({
        where: { id: delivery.id },
        data: { status: "FAILED", claimedAt: null, lastError: reason },
      });
      await completeCampaignIfDone(campaign.id);
      return { status: "FAILED", error: reason };
    }
    const delaySeconds = backoffSecondsFor(delivery.attempts);
    await prisma.researchEmailDelivery.update({
      where: { id: delivery.id },
      data: {
        claimedAt: null,
        lastError: reason,
        nextAttemptAt: new Date(now.getTime() + delaySeconds * 1000),
      },
    });
    return { status: "RETRY", delaySeconds, error: reason };
  }

  // The link has done its job once sent; drop the plaintext token from the row.
  const { surveyLink: _sent, ...rest } = vars;
  await prisma.researchEmailDelivery.update({
    where: { id: delivery.id },
    data: {
      status: "SENT",
      sentAt: now,
      claimedAt: null,
      lastError: null,
      vars: JSON.stringify(_sent ? { ...rest, surveyLink: "(sent)" } : rest),
    },
  });
  await completeCampaignIfDone(campaign.id);
  return { status: "SENT" };
}

/** Rows stuck PENDING past their due time with no live claim. */
export async function findStrandedResearchEmails(
  limit = 200,
  now: Date = new Date(),
): Promise<string[]> {
  const due = new Date(now.getTime() - RESEARCH_EMAIL_SWEEP_GRACE_MS);
  const leaseCutoff = new Date(now.getTime() - RESEARCH_EMAIL_LEASE_MS);
  const rows = await prisma.researchEmailDelivery.findMany({
    where: {
      status: "PENDING",
      attempts: { lt: RESEARCH_EMAIL_MAX_ATTEMPTS },
      nextAttemptAt: { lte: due },
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    select: { id: true },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
  });
  return rows.map((r) => r.id);
}

/** Close out rows that used every attempt, then any campaign left with nothing pending. */
export async function failExhaustedResearchEmails(): Promise<number> {
  const leaseCutoff = new Date(Date.now() - RESEARCH_EMAIL_LEASE_MS);
  const { count } = await prisma.researchEmailDelivery.updateMany({
    where: {
      status: "PENDING",
      attempts: { gte: RESEARCH_EMAIL_MAX_ATTEMPTS },
      OR: [{ claimedAt: null }, { claimedAt: { lt: leaseCutoff } }],
    },
    data: {
      status: "FAILED",
      claimedAt: null,
      lastError: `Gave up after ${RESEARCH_EMAIL_MAX_ATTEMPTS} delivery attempts`,
    },
  });
  const sending = await prisma.researchEmailCampaign.findMany({
    where: { status: "SENDING" },
    select: { id: true },
  });
  for (const c of sending) await completeCampaignIfDone(c.id);
  return count;
}

/** Worker tick: expand due campaigns and enqueue their deliveries. */
export async function runResearchEmailScheduler(): Promise<number> {
  const ids = await materializeDueCampaigns();
  if (ids.length > 0) enqueueResearchEmails(ids);
  return ids.length;
}
