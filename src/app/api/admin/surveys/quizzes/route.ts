import { NextRequest, NextResponse } from "next/server";
import { requireAdminDataReader } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const MAX_QUIZZES = 200;

/**
 * GET /api/admin/surveys/quizzes?q=&ids=
 * Lightweight quiz catalog for the post-survey quiz-eligibility picker and the
 * post-survey email audience filter. Returns teacher-owned and pool quizzes
 * with teacher name, class names, question count, and completed attempt count.
 * Always includes any explicitly requested `ids` so existing selections stay
 * visible even when outside the top 200 or search filter.
 */
export async function GET(req: NextRequest) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().toLowerCase();
  const idsParam = (req.nextUrl.searchParams.get("ids") ?? "").trim();
  const pinnedIds = idsParam
    ? [
        ...new Set(
          idsParam
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ].slice(0, 100)
    : [];

  const select = {
    id: true,
    name: true,
    sourceQuizId: true,
    createdAt: true,
    teacher: {
      select: {
        user: { select: { firstName: true, lastName: true } },
      },
    },
    classQuizzes: {
      select: { class: { select: { name: true } } },
    },
    _count: { select: { questions: true } },
  } as const;

  // Fetch recent quizzes (bounded) plus any pinned IDs. SQLite LIKE is ASCII
  // case-insensitive, and filtering in memory keeps the query portable.
  const [recent, pinned] = await Promise.all([
    prisma.quiz.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q ? 500 : MAX_QUIZZES,
      select,
    }),
    pinnedIds.length > 0
      ? prisma.quiz.findMany({
          where: { id: { in: pinnedIds } },
          select,
        })
      : Promise.resolve([]),
  ]);

  const byId = new Map<string, (typeof recent)[number]>();
  for (const row of pinned) byId.set(row.id, row);
  for (const row of recent) {
    if (byId.has(row.id)) continue;
    if (q) {
      const teacherName = row.teacher
        ? `${row.teacher.user.firstName} ${row.teacher.user.lastName}`.toLowerCase()
        : "";
      const classNames = row.classQuizzes
        .map((cq) => cq.class.name.toLowerCase())
        .join(" ");
      if (
        !row.name.toLowerCase().includes(q) &&
        !teacherName.includes(q) &&
        !classNames.includes(q)
      ) {
        continue;
      }
    }
    byId.set(row.id, row);
    if (byId.size >= MAX_QUIZZES + pinned.length) break;
  }

  const pinnedSet = new Set(pinnedIds);
  const list = [...byId.values()].sort((a, b) => {
    const aPinned = pinnedSet.has(a.id) ? 0 : 1;
    const bPinned = pinnedSet.has(b.id) ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
  const quizIds = list.map((row) => row.id);
  const counts =
    quizIds.length > 0
      ? await prisma.quizAttempt.groupBy({
          by: ["quizId"],
          where: { quizId: { in: quizIds }, completedAt: { not: null } },
          _count: { _all: true },
        })
      : [];
  const completedCountByQuiz = new Map<string, number>();
  for (const row of counts) {
    if (row.quizId) completedCountByQuiz.set(row.quizId, row._count._all);
  }

  return NextResponse.json({
    quizzes: list.map((row) => ({
      id: row.id,
      name: row.name,
      teacherName: row.teacher
        ? `${row.teacher.user.firstName} ${row.teacher.user.lastName}`.trim()
        : null,
      classNames: [
        ...new Set(row.classQuizzes.map((cq) => cq.class.name)),
      ].sort(),
      questionCount: row._count.questions,
      completedAttemptCount: completedCountByQuiz.get(row.id) ?? 0,
      isCopy: row.sourceQuizId !== null,
    })),
  });
}
