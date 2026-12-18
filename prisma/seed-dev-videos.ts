import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import { resolveDatabaseUrl } from "../src/lib/db-url";
import { isDevVideoDemoEnabled, installPhysicsDemo } from "./dev-video-demo";

// Shared dev uses an existing teacher. Never run the account-resetting local demo here.
const classId = "video-physics-demo";
async function main() {
  const login = process.env.DEV_TEST_TEACHER_LOGIN?.trim().toLowerCase();
  if (!isDevVideoDemoEnabled() || !login)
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
    await installPhysicsDemo(prisma, classId, teacher, owner);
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
