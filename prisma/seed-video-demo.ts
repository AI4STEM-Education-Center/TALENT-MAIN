/**
 * Local teacher demo for YouTube learning materials.
 *
 * Seeds a demo class with the three Creative Commons physics lessons from the
 * December 18, 2026 pilot, replaying the pilot's REAL timed evidence:
 *   scripts/video-pilot/results/segments.jsonl      transcript + frame notes
 *   scripts/video-pilot/results/descriptions.jsonl  Qwen4 ten-second descriptions
 *   scripts/video-pilot/benchmark/platform/results/ranking.json  concept tags
 * Every seeded source is marked dataOrigin "PILOT_DEMO" and the UI labels it
 * as pilot replay, distinct from anything processed live.
 *
 * Accounts (password from VIDEO_DEMO_PASSWORD, else generated and printed):
 *   video-teacher   owns "Physics 101 · Forces & Motion"
 *   video-student   enrolled in Physics 101
 *   video-outsider  enrolled only in "Physics 102 · Waves" (isolation check)
 *   video-admin     administrator
 *
 * Refuses to run against production. Re-running resets only the demo rows.
 *   npm run seed:video-demo
 */
import { PrismaClient } from "@prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveDatabaseUrl } from "../src/lib/db-url";
import { seedPhysicsLessons } from "./video-fixtures";

const adapter = new PrismaBetterSqlite3({ url: resolveDatabaseUrl() });
const prisma = new PrismaClient({ adapter });

async function ensureUser(
  username: string,
  role: "TEACHER" | "STUDENT" | "ADMIN",
  firstName: string,
  lastName: string,
  hashedPassword: string,
) {
  const email = `${username}@demo.invalid`;
  const existing = await prisma.user.findUnique({
    where: { email },
    include: { teacher: true, student: true },
  });
  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { hashedPassword },
    });
    return existing;
  }
  return prisma.user.create({
    data: {
      email,
      username,
      hashedPassword,
      firstName,
      lastName,
      role,
      ...(role === "TEACHER" ? { teacher: { create: {} } } : {}),
      ...(role === "STUDENT" ? { student: { create: {} } } : {}),
    },
    include: { teacher: true, student: true },
  });
}

async function main() {
  const env = (process.env.APP_ENV ?? "").toLowerCase();
  if (
    process.env.NODE_ENV === "production" ||
    env === "prod" ||
    env === "production"
  ) {
    console.log("seed-video-demo: refusing to run against production.");
    return;
  }
  const password =
    process.env.VIDEO_DEMO_PASSWORD ||
    crypto.randomBytes(9).toString("base64url");
  const hashed = await bcrypt.hash(password, 10);
  const teacherUser = await ensureUser(
    "video-teacher",
    "TEACHER",
    "Rosa",
    "Alvarez",
    hashed,
  );
  const studentUser = await ensureUser(
    "video-student",
    "STUDENT",
    "Sam",
    "Okafor",
    hashed,
  );
  const outsiderUser = await ensureUser(
    "video-outsider",
    "STUDENT",
    "Lee",
    "Park",
    hashed,
  );
  await ensureUser("video-admin", "ADMIN", "Avery", "Admin", hashed);
  const teacher = await prisma.teacher.findUniqueOrThrow({
    where: { userId: teacherUser.id },
  });
  const student = await prisma.student.findUniqueOrThrow({
    where: { userId: studentUser.id },
  });
  const outsider = await prisma.student.findUniqueOrThrow({
    where: { userId: outsiderUser.id },
  });

  // ── Reset previous demo rows (demo teacher only) ─────────────────────────
  await prisma.learningMaterial.deleteMany({
    where: {
      teacherId: teacher.id,
      sourceType: "YOUTUBE",
      video: { dataOrigin: "PILOT_DEMO" },
    },
  });
  await prisma.class.deleteMany({ where: { teacherId: teacher.id } });
  await prisma.topic.deleteMany({
    where: { teacherId: teacher.id, contentType: "MATERIAL" },
  });

  const physics = await prisma.class.create({
    data: {
      name: "Physics 101 · Forces & Motion",
      description:
        "Demo class for YouTube learning materials (pilot replay data).",
      teacherId: teacher.id,
      enrollments: { create: { studentId: student.id } },
    },
  });
  const waves = await prisma.class.create({
    data: {
      name: "Physics 102 · Waves",
      description:
        "A second class with no video grants — used to check isolation.",
      teacherId: teacher.id,
      enrollments: { create: { studentId: outsider.id } },
    },
  });
  const topic = await prisma.topic.create({
    data: {
      name: "Lesson videos",
      contentType: "MATERIAL",
      teacherId: teacher.id,
    },
  });

  const created = await seedPhysicsLessons(
    prisma,
    teacher,
    teacherUser,
    physics,
    topic,
    false,
  );
  const credsFile = path.join(
    process.cwd(),
    "prisma/data/video-demo-credentials.txt",
  );
  fs.mkdirSync(path.dirname(credsFile), { recursive: true });
  fs.writeFileSync(
    credsFile,
    `Local demo only — not production.\nusernames: video-teacher, video-student, video-outsider, video-admin\npassword: ${password}\nclass: ${physics.id}\n`,
    { mode: 0o600 },
  );
  console.log("YouTube demo ready (pilot replay data, not production):");
  console.log(`  class      ${physics.name}  (${physics.id})`);
  console.log(`  isolation  ${waves.name}  (${waves.id})`);
  console.log(
    `  studio     /teacher/classes/${physics.id}/videos/${created["iaauRiRX4do"].materialId}`,
  );
  console.log(
    `  logins     video-teacher / video-student / video-outsider / video-admin`,
  );
  console.log(
    `  password   ${process.env.VIDEO_DEMO_PASSWORD ? "(from VIDEO_DEMO_PASSWORD)" : password}`,
  );
  console.log(
    `  saved to   prisma/data/video-demo-credentials.txt (gitignored)`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
