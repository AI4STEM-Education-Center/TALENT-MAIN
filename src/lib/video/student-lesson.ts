import { prisma } from "@/lib/prisma";
import { getStudentVideoMaterial } from "./access";
import { studentEvidence } from "./student";

/**
 * Everything a student may see for one published lesson: approved clips for
 * their granting classes (or shared), student-visible notes, and the
 * transcript. Null for drafts, revoked links and removed sources.
 */
export async function loadStudentLesson(studentId: string, materialId: string) {
  const ctx = await getStudentVideoMaterial(studentId, materialId);
  if (!ctx) return null;
  const classIds = ctx.classes.map((c) => c.id);
  const [clips, evidence] = await Promise.all([
    prisma.videoClip.findMany({
      where: {
        revisionId: ctx.revision.id,
        status: "APPROVED",
        OR: [{ classId: null }, { classId: { in: classIds } }],
      },
      orderBy: { startMs: "asc" },
      select: {
        id: true,
        title: true,
        explanation: true,
        startMs: true,
        endMs: true,
      },
    }),
    studentEvidence(
      ctx.revision.id,
      { startMs: 0, endMs: ctx.revision.durationMs },
      classIds,
    ),
  ]);
  return {
    materialId,
    title: ctx.material.title ?? ctx.material.originalName,
    youtubeId: ctx.revision.youtubeId,
    durationMs: ctx.revision.durationMs,
    attribution: ctx.source.attribution,
    topic:
      ctx.material.topic?.contentType === "MATERIAL"
        ? ctx.material.topic.name
        : null,
    classes: ctx.classes,
    clips,
    moments: evidence.moments.map((m) => ({
      startMs: m.startMs,
      endMs: m.endMs,
      transcript: m.transcript,
    })),
    notes: evidence.teacherNotes,
  };
}

export type StudentLesson = NonNullable<
  Awaited<ReturnType<typeof loadStudentLesson>>
>;
