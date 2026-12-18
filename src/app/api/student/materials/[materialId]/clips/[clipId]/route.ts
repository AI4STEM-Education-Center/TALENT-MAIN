import { prisma } from "@/lib/prisma";
import { getStudentVideoMaterial } from "@/lib/video/access";
import { json } from "@/lib/video/http";
import { sessionStudentId, studentEvidence } from "@/lib/video/student";

export const runtime = "nodejs";

/**
 * Resolve an approved clip for playback. Rechecks enrollment, the class grant,
 * publication, source availability, revision and bounds on every call. Any
 * failure is the same generic 404, so a revoked student learns nothing.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ materialId: string; clipId: string }> },
) {
  const notFound = () =>
    json({ error: "This clip is no longer available." }, 404);
  const studentId = await sessionStudentId();
  if (!studentId) return notFound();
  const { materialId, clipId } = await params;
  const ctx = await getStudentVideoMaterial(studentId, materialId);
  if (!ctx) return notFound();
  const classIds = ctx.classes.map((c) => c.id);
  const clip = await prisma.videoClip.findFirst({
    where: {
      id: clipId,
      materialId,
      revisionId: ctx.revision.id,
      status: "APPROVED",
      OR: [{ classId: null }, { classId: { in: classIds } }],
    },
  });
  if (
    !clip ||
    clip.startMs < 0 ||
    clip.endMs > ctx.revision.durationMs ||
    clip.endMs <= clip.startMs
  )
    return notFound();
  const evidence = await studentEvidence(ctx.revision.id, clip, classIds);
  return json({
    materialId,
    title: ctx.material.title ?? ctx.material.originalName,
    youtubeId: ctx.revision.youtubeId,
    clip: {
      id: clip.id,
      title: clip.title,
      explanation: clip.explanation,
      startMs: clip.startMs,
      endMs: clip.endMs,
    },
    ...evidence,
  });
}
