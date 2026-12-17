import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi, requireAdminDataReader } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import {
  isSurveyKind,
  isSurveyRole,
  normalizeSurveyQuestions,
  parseRequiredQuizIds,
  periodForKind,
} from "@/lib/survey";
import { findSurveyTemplate, SURVEY_TEMPLATES } from "@/lib/survey-templates";
import { countPostPromptAudience } from "@/lib/survey-server";

export const runtime = "nodejs";

/**
 * GET /api/admin/surveys — every survey form with its response count, and for
 * a post-survey prompting in-app, its audience size and how many finished.
 */
export async function GET() {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const forms = await prisma.surveyForm.findMany({
    orderBy: [
      { kind: "desc" },
      { role: "asc" },
      { period: "asc" },
      { createdAt: "desc" },
    ],
    select: {
      id: true,
      kind: true,
      role: true,
      period: true,
      promptInApp: true,
      promptStartedAt: true,
      requiredQuizIds: true,
      interviewSignupUrl: true,
      interviewCompensationCents: true,
      title: true,
      isEnabled: true,
      status: true,
      errorMessage: true,
      pdfName: true,
      pdfKey: true,
      questions: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { responses: true } },
    },
  });
  const parsedQuizIdsByForm = new Map(
    forms.map((f) => [
      f.id,
      f.kind === "POST" && f.role === "STUDENT"
        ? parseRequiredQuizIds(f.requiredQuizIds)
        : [],
    ]),
  );
  const allRequiredQuizIds = [
    ...new Set([...parsedQuizIdsByForm.values()].flat()),
  ];
  const [promptEntries, existingQuizzes] = await Promise.all([
    Promise.all(
      forms
        .filter((f) => f.promptInApp)
        .map(async (f) => [f.id, await countPostPromptAudience(f)] as const),
    ),
    allRequiredQuizIds.length > 0
      ? prisma.quiz.findMany({
          where: { id: { in: allRequiredQuizIds } },
          select: { id: true },
        })
      : Promise.resolve([]),
  ]);
  const promptCounts = new Map(promptEntries);
  const existingQuizIds = new Set(existingQuizzes.map((q) => q.id));
  return NextResponse.json({
    forms: forms.map(
      ({ questions, pdfKey, _count, requiredQuizIds: _raw, ...f }) => {
        const reqIds = parsedQuizIdsByForm.get(f.id) ?? [];
        const missingRequiredQuizCount = reqIds.filter(
          (qid) => !existingQuizIds.has(qid),
        ).length;
        const isStudentPost = f.kind === "POST" && f.role === "STUDENT";
        return {
          ...f,
          requiredQuizIds: reqIds,
          missingRequiredQuizCount,
          interviewSignupUrl: isStudentPost ? f.interviewSignupUrl : null,
          interviewCompensationCents:
            isStudentPost && f.interviewSignupUrl
              ? f.interviewCompensationCents
              : null,
          hasPdf: !!pdfKey,
          responseCount: _count.responses,
          questionCount: normalizeSurveyQuestions(safeParse(questions)).filter(
            (q) => q.type !== "section",
          ).length,
          promptAudience: promptCounts.get(f.id) ?? null,
        };
      },
    ),
    templates: SURVEY_TEMPLATES.map((t) => ({
      key: t.key,
      kind: t.kind,
      role: t.role,
      title: t.title,
    })),
  });
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return [];
  }
}

/**
 * POST /api/admin/surveys — create a form from a built-in template
 * ({ templateKey, period? }) or blank ({ kind, role, title, period? }). PDF
 * uploads go through /api/admin/surveys/upload. New forms start disabled;
 * `period` (1 | 2 | 3, default 1) only applies to post-surveys.
 */
export async function POST(req: NextRequest) {
  const session = await requireAdminApi();
  if (session instanceof Response) return session;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body.templateKey === "string") {
    const template = findSurveyTemplate(body.templateKey);
    if (!template)
      return NextResponse.json({ error: "Unknown template." }, { status: 400 });
    const form = await prisma.surveyForm.create({
      data: {
        kind: template.kind,
        role: template.role,
        period: periodForKind(template.kind, body.period),
        title: template.title,
        description: template.description,
        questions: JSON.stringify(template.questions),
        createdById: session.user.id,
      },
      select: { id: true },
    });
    return NextResponse.json({ id: form.id }, { status: 201 });
  }

  if (!isSurveyKind(body.kind) || !isSurveyRole(body.role))
    return NextResponse.json(
      { error: "Choose a survey type and audience." },
      { status: 400 },
    );
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 200)
      : "Untitled survey";
  const form = await prisma.surveyForm.create({
    data: {
      kind: body.kind,
      role: body.role,
      period: periodForKind(body.kind, body.period),
      title,
      createdById: session.user.id,
    },
    select: { id: true },
  });
  return NextResponse.json({ id: form.id }, { status: 201 });
}
