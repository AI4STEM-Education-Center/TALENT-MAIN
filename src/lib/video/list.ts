import { prisma } from "@/lib/prisma";

/** Staff list of a class's YouTube lessons (owner-filtered unless admin). */
export async function listClassVideos(
  classId: string,
  ownerTeacherId: string | null,
) {
  const rows = await prisma.learningMaterial.findMany({
    where: {
      sourceType: "YOUTUBE",
      classLinks: { some: { classId } },
      ...(ownerTeacherId ? { teacherId: ownerTeacherId } : {}),
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      title: true,
      originalName: true,
      createdAt: true,
      video: {
        select: {
          youtubeId: true,
          durationMs: true,
          channelTitle: true,
          dataOrigin: true,
          availability: true,
          publishedRevisionId: true,
          revisions: {
            orderBy: { number: "desc" },
            take: 1,
            select: {
              status: true,
              coverage: true,
              _count: { select: { cues: true, clips: true } },
              importJob: {
                select: { status: true, processedMs: true, totalMs: true },
              },
            },
          },
        },
      },
    },
  });
  return rows.map((m) => ({
    id: m.id,
    title: m.title ?? m.originalName,
    createdAt: m.createdAt.toISOString(),
    youtubeId: m.video?.youtubeId ?? "",
    durationMs: m.video?.durationMs ?? 0,
    channelTitle: m.video?.channelTitle ?? null,
    dataOrigin: m.video?.dataOrigin ?? "TEACHER",
    availability: m.video?.availability ?? "UNKNOWN",
    published: !!m.video?.publishedRevisionId,
    latest: m.video?.revisions[0]
      ? {
          status: m.video.revisions[0].status,
          coverage: m.video.revisions[0].coverage,
          cues: m.video.revisions[0]._count.cues,
          clips: m.video.revisions[0]._count.clips,
          importJob: m.video.revisions[0].importJob,
        }
      : null,
  }));
}
