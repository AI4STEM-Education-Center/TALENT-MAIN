import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { isVideoFeatureEnabled } from "./access";
import { overlaps, parseJsonArray } from "./core";

/** The session's Student id when the feature is on, else null. */
export async function sessionStudentId(): Promise<string | null> {
  if (!isVideoFeatureEnabled()) return null;
  const session = await auth();
  if (!session?.user || session.user.role !== "STUDENT") return null;
  const student = await prisma.student.findUnique({
    where: { userId: session.user.id },
    select: { id: true },
  });
  return student?.id ?? null;
}

/**
 * Student-safe text for a time range of a published revision: transcript and
 * approved description per ten-second moment, plus notes the teacher marked
 * for students in a granting class (or shared). Staff-only notes, synonyms and
 * corrections stay out.
 */
export async function studentEvidence(
  revisionId: string,
  range: { startMs: number; endMs: number },
  grantingClassIds: string[],
) {
  const [cues, notes] = await Promise.all([
    prisma.videoCue.findMany({
      where: {
        revisionId,
        startMs: { lt: range.endMs },
        endMs: { gt: range.startMs },
      },
      orderBy: { startMs: "asc" },
      select: {
        startMs: true,
        endMs: true,
        transcript: true,
        description: true,
        onScreenText: true,
      },
    }),
    prisma.videoAnnotation.findMany({
      where: {
        revisionId,
        visibility: "STUDENT",
        status: "APPROVED",
        kind: "NOTE",
        OR: [{ classId: null }, { classId: { in: grantingClassIds } }],
      },
      select: { body: true, startMs: true, endMs: true },
    }),
  ]);
  return {
    moments: cues.map((c) => ({
      startMs: c.startMs,
      endMs: c.endMs,
      transcript: c.transcript,
      description: c.description,
      onScreenText: parseJsonArray(c.onScreenText),
    })),
    teacherNotes: notes.filter((n) => overlaps(n, range)),
  };
}
