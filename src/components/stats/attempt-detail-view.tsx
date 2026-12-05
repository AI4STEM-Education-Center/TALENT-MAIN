import {
  requireStatsClass,
  requireStatsUser,
  type StatsAudience,
} from "@/lib/stats-access";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowLeft } from "lucide-react";
import {
  ScoreBanner,
  QuizReviewList,
} from "@/components/student/QuizReviewResult";
import { TeacherAttemptResources } from "@/components/teacher/TeacherAttemptResources";
import { parseReviewSnapshot, type ResultStatus } from "@/lib/exam-results";
import { presignStoredRecommendations } from "@/lib/exam-results-engine";
import { alternativeNotice } from "@/lib/alternative-retake";
import {
  presignQuestionFigure,
  presignOptionImage,
} from "@/lib/question-figures";
import { LocalTime } from "@/components/ui/local-time";

const fmtDateTime = (d: Date) => (
  <LocalTime value={d} format="dateTimeMedium" />
);

/**
 * Staff-only full attempt detail: the complete per-question review with the
 * correct answers revealed. Students never reach this — their own results are
 * blind (score % + AI summary + holistic recommendations only). Ownership: the
 * ExamResult's class must belong to the requesting teacher and the student in
 * the URL must match the result's student.
 */
const STUDENT_TIMELINE_PATH = /^\/admin\/students\/[A-Za-z0-9_-]+$/;

function resolveSafeReturnTo(
  audience: StatsAudience,
  sp: Record<string, string | string[] | undefined> | undefined,
): string | null {
  if (audience !== "admin") return null;
  const raw = typeof sp?.returnTo === "string" ? sp.returnTo.trim() : "";
  return STUDENT_TIMELINE_PATH.test(raw) ? raw : null;
}

export async function AttemptDetailView({
  params,
  searchParams,
  audience,
}: {
  audience: StatsAudience;
  params: Promise<{ id: string; studentId: string; attemptId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, studentId, attemptId } = await params;
  const safeReturnTo = resolveSafeReturnTo(
    audience,
    searchParams ? await searchParams : undefined,
  );
  if (audience === "admin") await requireStatsUser(audience);
  else await requireStatsClass(id, audience);
  const basePath = `/${audience}/classes/${id}`;

  // The ExamResult is the durable snapshot (keyed by the QuizAttempt id).
  const examResult = await prisma.examResult.findUnique({
    where: { quizAttemptId: attemptId },
  });
  if (
    !examResult ||
    examResult.classId !== id ||
    examResult.studentId !== studentId
  )
    notFound();

  const snapshot = parseReviewSnapshot(examResult.reviewSnapshot);
  const recommendations = await presignStoredRecommendations(
    examResult.recommendations,
  );

  // Attach transient presigned URLs (never persisted) for figures + image
  // answer-choices, mirroring how the old student results page did it.
  await Promise.all(
    snapshot.questions.map(async (q) => {
      if (q.figureStorageKey) {
        q.figureUrl = await presignQuestionFigure({
          figureStorageKey: q.figureStorageKey,
          figureBucket: null,
        });
      }
      await Promise.all(
        q.options.map(async (o) => {
          if (o.imageStorageKey) {
            o.imageUrl = await presignOptionImage({
              imageStorageKey: o.imageStorageKey,
              imageBucket: null,
            });
          }
        }),
      );
    }),
  );

  return (
    <div className="max-w-none space-y-6 p-4 md:p-6">
      <Button variant="ghost" size="sm" asChild>
        <Link
          href={
            safeReturnTo ??
            (audience === "admin"
              ? `/admin/usage?studentId=${studentId}`
              : `${basePath}/students/${studentId}/stats`)
          }
        >
          <ArrowLeft className="size-4" />{" "}
          {safeReturnTo ? "Back to student timeline" : "Back to student"}
        </Link>
      </Button>

      <div className="max-w-6xl">
        <h1 className="text-2xl font-bold">
          {examResult.studentName || "Attempt detail"}
        </h1>
        <p className="text-muted-foreground text-sm mt-1">
          {examResult.quizName} · completed{" "}
          {fmtDateTime(examResult.completedAt)}
        </p>
        {examResult.practiceVersionName && (
          <p className="text-muted-foreground text-sm mt-1">
            {alternativeNotice(
              examResult.practiceVersionName,
              examResult.excludedCount,
            )}
          </p>
        )}
      </div>

      <Card className="max-w-6xl">
        <CardContent className="py-5">
          <ScoreBanner
            score={examResult.score}
            correct={examResult.correctCount}
            total={examResult.totalCount}
          />
        </CardContent>
      </Card>

      <TeacherAttemptResources
        attemptId={audience === "teacher" ? attemptId : undefined}
        summary={examResult.summary}
        summaryStatus={examResult.summaryStatus as ResultStatus}
        summaryMetrics={
          examResult.summaryAiModel
            ? {
                model: examResult.summaryAiModel,
                provider: examResult.summaryAiProvider,
                serviceTier: examResult.summaryServiceTier,
                thinkingLevel: examResult.summaryThinkingLevel,
                ttftMs: examResult.summaryTtftMs,
                generationMs: examResult.summaryGenerationMs,
                totalMs: examResult.summaryTotalMs,
                tokens: examResult.summaryTokens,
                tokensEstimated: examResult.summaryTokensEstimated === true,
              }
            : null
        }
        recommendations={recommendations.items}
        recommendationsStatus={examResult.recommendationsStatus as ResultStatus}
        recommendationMetrics={
          examResult.recsAiModel
            ? {
                model: examResult.recsAiModel,
                provider: examResult.recsAiProvider,
                serviceTier: examResult.recsServiceTier,
                thinkingLevel: examResult.recsThinkingLevel,
                ttftMs: examResult.recsTtftMs,
                generationMs: examResult.recsGenerationMs,
                totalMs: examResult.recsTotalMs,
                tokens: examResult.recsTokens,
                tokensEstimated: examResult.recsTokensEstimated === true,
              }
            : null
        }
        simulations={recommendations.simulations ?? []}
      />

      <div className="max-w-6xl">
        <QuizReviewList
          questions={snapshot.questions}
          errorMisconceptions={recommendations.errorMisconceptions}
        />
      </div>
    </div>
  );
}
