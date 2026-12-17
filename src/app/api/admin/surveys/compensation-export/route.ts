import { NextRequest, NextResponse } from "next/server";
import { logDataExport, requireAdminDataReader } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import {
  interviewOfferFromForm,
  isSurveyPeriod,
  parseRequiredQuizIds,
  surveyFormLabel,
  type SurveyPeriod,
} from "@/lib/survey";
import {
  buildCompensationVerificationCsv,
  csvFilename,
  type CompensationVerificationRow,
} from "@/lib/survey-csv";

export const runtime = "nodejs";

function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

/**
 * GET /api/admin/surveys/compensation-export
 * Downloads a CSV of all students who completed POST survey(s), one row per
 * completed student post-survey submission, for verifying compensation claims.
 *
 * Query params:
 * - `formId`: export a single student POST survey form (404 if missing, 400 if not student POST).
 * - `period`: `1 | 2 | 3` to narrow to one study period (400 if invalid).
 * - `onlyWithCompensationLink`: `"1"` or `"true"` to include only forms that have a compensation link set.
 */
export async function GET(req: NextRequest) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const sp = req.nextUrl.searchParams;
  const formIdParam = sp.get("formId")?.trim() || null;
  const periodParam = sp.get("period")?.trim() || null;
  const onlyWithLinkRaw = sp.get("onlyWithCompensationLink")?.trim() ?? "";
  const onlyWithCompensationLink =
    onlyWithLinkRaw === "1" || onlyWithLinkRaw === "true";

  let period: SurveyPeriod | null = null;
  if (periodParam !== null) {
    const parsed = Number(periodParam);
    if (!Number.isInteger(parsed) || !isSurveyPeriod(parsed)) {
      return NextResponse.json(
        { error: "Study period must be 1, 2, or 3." },
        { status: 400 },
      );
    }
    period = parsed;
  }

  let scopedForm: { id: string; title: string; period: number } | null = null;
  if (formIdParam) {
    const form = await prisma.surveyForm.findUnique({
      where: { id: formIdParam },
      select: { id: true, kind: true, role: true, title: true, period: true },
    });
    if (!form) {
      return NextResponse.json({ error: "Survey not found." }, { status: 404 });
    }
    if (form.kind !== "POST" || form.role !== "STUDENT") {
      return NextResponse.json(
        {
          error:
            "Compensation verification export is only available for student post-surveys.",
        },
        { status: 400 },
      );
    }
    scopedForm = form;
  }

  const responses = await prisma.surveyResponse.findMany({
    where: {
      kind: "POST",
      role: "STUDENT",
      ...(scopedForm ? { formId: scopedForm.id } : {}),
      form: {
        kind: "POST",
        role: "STUDENT",
        ...(period !== null ? { period } : {}),
        ...(onlyWithCompensationLink
          ? { interviewSignupUrl: { not: null } }
          : {}),
      },
    },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    include: {
      form: {
        select: {
          id: true,
          kind: true,
          role: true,
          period: true,
          title: true,
          requiredQuizIds: true,
          interviewSignupUrl: true,
          interviewCompensationCents: true,
        },
      },
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          student: {
            select: {
              id: true,
              enrollments: {
                select: { class: { select: { name: true } } },
              },
            },
          },
        },
      },
      compensationEmail: {
        select: {
          status: true,
          sentAt: true,
          compensationUrl: true,
        },
      },
    },
  });

  // Batched lookup of each student's latest non-null UGA ID from IRB consent records.
  const userIds = [
    ...new Set(responses.flatMap((r) => (r.userId ? [r.userId] : []))),
  ];
  const ugaIdByUser = new Map<string, string>();
  if (userIds.length > 0) {
    const CHUNK = 500;
    for (let i = 0; i < userIds.length; i += CHUNK) {
      const chunk = userIds.slice(i, i + CHUNK);
      const consents = await prisma.consentRecord.findMany({
        where: {
          userId: { in: chunk },
          role: "STUDENT",
          ugaId: { not: null },
        },
        orderBy: [{ signedAt: "desc" }, { id: "desc" }],
        select: { userId: true, ugaId: true },
      });
      for (const c of consents) {
        if (c.userId && c.ugaId && !ugaIdByUser.has(c.userId)) {
          ugaIdByUser.set(c.userId, c.ugaId);
        }
      }
    }
  }

  // Batched lookup of required quiz names and completed attempts across exported forms.
  const requiredQuizIdsByForm = new Map<string, string[]>();
  const allRequiredQuizIds = new Set<string>();
  for (const r of responses) {
    if (!requiredQuizIdsByForm.has(r.formId)) {
      const ids = parseRequiredQuizIds(r.form.requiredQuizIds);
      requiredQuizIdsByForm.set(r.formId, ids);
      for (const qid of ids) allRequiredQuizIds.add(qid);
    }
  }
  const studentIds = [
    ...new Set(
      responses.flatMap((r) =>
        r.user?.student?.id ? [r.user.student.id] : [],
      ),
    ),
  ];
  const quizNameById = new Map<string, string>();
  const completedQuizzesByStudent = new Map<string, Set<string>>();
  if (allRequiredQuizIds.size > 0) {
    const quizIdList = [...allRequiredQuizIds];
    const quizzes = await prisma.quiz.findMany({
      where: { id: { in: quizIdList } },
      select: { id: true, name: true },
    });
    for (const q of quizzes) quizNameById.set(q.id, q.name);

    if (studentIds.length > 0) {
      const CHUNK = 500;
      for (let i = 0; i < studentIds.length; i += CHUNK) {
        const chunk = studentIds.slice(i, i + CHUNK);
        const attempts = await prisma.quizAttempt.findMany({
          where: {
            studentId: { in: chunk },
            quizId: { in: quizIdList },
            completedAt: { not: null },
          },
          select: { studentId: true, quizId: true },
          distinct: ["studentId", "quizId"],
        });
        for (const a of attempts) {
          if (!a.quizId) continue;
          let set = completedQuizzesByStudent.get(a.studentId);
          if (!set) {
            set = new Set<string>();
            completedQuizzesByStudent.set(a.studentId, set);
          }
          set.add(a.quizId);
        }
      }
    }
  }

  const rows: CompensationVerificationRow[] = responses.map((r) => {
    const fallbackName = splitName(r.nameSnapshot);
    const firstName = r.user?.firstName ?? fallbackName.firstName;
    const lastName = r.user?.lastName ?? fallbackName.lastName;
    const studentName = `${firstName} ${lastName}`.trim() || r.nameSnapshot;
    const classes = [
      ...new Set((r.user?.student?.enrollments ?? []).map((e) => e.class.name)),
    ].sort();
    const offer = interviewOfferFromForm(r.form);
    const reqQuizIds = requiredQuizIdsByForm.get(r.formId) ?? [];
    const studentId = r.user?.student?.id ?? null;
    const completedSet = studentId
      ? completedQuizzesByStudent.get(studentId)
      : undefined;
    const completedRequiredQuizzes = reqQuizIds
      .filter((qid) => completedSet?.has(qid))
      .map((qid) => quizNameById.get(qid) ?? qid);

    return {
      responseId: r.id,
      submittedAt: r.submittedAt,
      source: r.source,
      userId: r.userId,
      studentName,
      firstName,
      lastName,
      accountEmail: r.user?.email ?? "",
      submittedEmail: r.emailSnapshot,
      ugaId: r.userId ? (ugaIdByUser.get(r.userId) ?? "") : "",
      classes,
      period: r.form.period,
      surveyTitle: r.form.title,
      formCompensationCents: offer?.compensationCents ?? null,
      formCompensationUrl: offer?.url ?? null,
      completedRequiredQuizzes,
      hasRequiredQuizFilter: reqQuizIds.length > 0,
      compensationEmailStatus: r.compensationEmail?.status ?? null,
      compensationEmailSentAt: r.compensationEmail?.sentAt ?? null,
      emailedCompensationUrl: r.compensationEmail?.compensationUrl ?? null,
      irbAgreed: r.irbAgreed,
    };
  });

  const csv = buildCompensationVerificationCsv(rows);
  const filenameBase = scopedForm
    ? `${scopedForm.title} period-${scopedForm.period} compensation list`
    : period !== null
      ? `${surveyFormLabel("POST", period)} compensation list`
      : "post-survey compensation list";

  await logDataExport(
    session.user,
    "post-survey compensation verification CSV",
    {
      formId: scopedForm?.id ?? null,
      period,
      onlyWithCompensationLink,
      rows: rows.length,
    },
  );

  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${csvFilename(filenameBase)}"`,
      "Cache-Control": "no-store",
    },
  });
}
