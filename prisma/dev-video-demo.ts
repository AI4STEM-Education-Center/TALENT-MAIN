import type { PrismaClient } from "@prisma/client";
import { resolveDatabaseUrl } from "../src/lib/db-url";
import { seedPhysicsLessons } from "./video-fixtures";

export function isDevVideoDemoEnabled() {
  return !(
    process.env.APP_ENV !== "dev" ||
    process.env.VIDEO_FEATURE_ENABLED !== "true" ||
    process.env.S3_KEY_PREFIX !== "dev/" ||
    !process.env.DEV_DATABASE_URL ||
    resolveDatabaseUrl() !== resolveDatabaseUrl(process.env.DEV_DATABASE_URL) ||
    (process.env.PROD_DATABASE_URL &&
      resolveDatabaseUrl() ===
        resolveDatabaseUrl(process.env.PROD_DATABASE_URL))
  );
}

// Never adopt another teacher's demo or overwrite edits on repeated setup.
export async function installPhysicsDemo(
  prisma: PrismaClient,
  classId: string,
  teacher: { id: string },
  owner: { id: string },
) {
  if (!isDevVideoDemoEnabled()) throw new Error("Expected a dev database.");
  await prisma.$transaction(
    async (tx) => {
      const existing = await tx.class.findUnique({
        where: { id: classId },
        select: { teacherId: true },
      });
      if (existing) {
        if (existing.teacherId !== teacher.id)
          throw new Error("Demo class owner mismatch.");
        return;
      }
      const physics = await tx.class.create({
        data: {
          id: classId,
          teacherId: teacher.id,
          name: "Physics 101 · Forces & Motion",
          description:
            "Three YouTube lessons with timed transcripts and visual descriptions from the TALENT pilot.",
        },
      });
      const topic = await tx.topic.create({
        data: {
          name: "Physics video demo",
          teacherId: teacher.id,
          contentType: "MATERIAL",
        },
      });
      await seedPhysicsLessons(tx, teacher, owner, physics, topic, true);
      const lessons = await tx.videoSource.findMany({
        where: { material: { classId }, dataOrigin: "PILOT_DEMO" },
        select: {
          publishedRevision: {
            select: {
              _count: { select: { cues: true, segments: true, clips: true } },
            },
          },
        },
      });
      if (
        lessons.length !== 3 ||
        lessons.some((l) => !l.publishedRevision?._count.clips) ||
        lessons.reduce(
          (n, l) => n + (l.publishedRevision?._count.cues ?? 0),
          0,
        ) !== 52 ||
        lessons.reduce(
          (n, l) => n + (l.publishedRevision?._count.segments ?? 0),
          0,
        ) !== 49
      )
        throw new Error("Incomplete physics demo. Rolling back.");
    },
    { timeout: 30_000 },
  );
}
