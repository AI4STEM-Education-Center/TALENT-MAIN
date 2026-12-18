import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { resolveDatabaseUrl } from "../src/lib/db-url";
import { seedPhysicsLessons } from "./video-fixtures";

// Shared dev uses an existing teacher. Never run the account-resetting local demo here.
const classId = "video-physics-demo";
async function main() {
  const login = process.env.DEV_TEST_TEACHER_LOGIN?.trim().toLowerCase();
  if (
    process.env.APP_ENV !== "dev" ||
    process.env.VIDEO_FEATURE_ENABLED !== "true" ||
    process.env.S3_KEY_PREFIX !== "dev/" ||
    !process.env.DEV_DATABASE_URL ||
    resolveDatabaseUrl() !== resolveDatabaseUrl(process.env.DEV_DATABASE_URL) ||
    (process.env.PROD_DATABASE_URL &&
      resolveDatabaseUrl() ===
        resolveDatabaseUrl(process.env.PROD_DATABASE_URL)) ||
    !login
  )
    throw new Error(
      "Expected the dev web container, dev database and dev test teacher.",
    );

  const prisma = new PrismaClient({
    adapter: new PrismaBetterSqlite3({ url: resolveDatabaseUrl() }),
  });
  try {
    const owner = await prisma.user.findFirstOrThrow({
      where: { role: "TEACHER", OR: [{ email: login }, { username: login }] },
      select: { id: true, teacher: { select: { id: true } } },
    });
    const teacher = owner.teacher;
    if (!teacher) throw new Error("Dev teacher profile missing.");
    await prisma.$transaction(
      async (tx) => {
        const existing = await tx.class.findUnique({
          where: { id: classId },
          select: { teacherId: true },
        });
        if (existing) {
          if (existing.teacherId !== teacher.id)
            throw new Error("Demo class owner mismatch.");
          console.log(
            "Physics demo already installed. Keeping current teacher edits.",
          );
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
    console.log("Dev video studio: /teacher/classes/video-physics-demo/videos");
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error: unknown) => {
  console.error(
    "Dev video setup failed",
    error instanceof Error ? error.name : "unknown",
  );
  process.exitCode = 1;
});
