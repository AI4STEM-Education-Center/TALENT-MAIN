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
import { extractOnScreenText } from "../src/lib/video/core";

const adapter = new PrismaBetterSqlite3({ url: resolveDatabaseUrl() });
const prisma = new PrismaClient({ adapter });

const PILOT = path.join(process.cwd(), "scripts/video-pilot");

const VIDEOS = [
  {
    id: "iaauRiRX4do",
    title: "Spinning Bike Wheel and Conservation of Angular Momentum",
    channel: "MITK12Videos",
    durationMs: 137_021,
    publish: true,
    transcriptOrigin: "ASR",
  },
  {
    id: "hTz_rGP4v9Y",
    title: "How Do X-rays Work?",
    channel: "NIBIB",
    durationMs: 88_956,
    publish: true,
    transcriptOrigin: "ASR",
  },
  {
    id: "0efXaBr_JcU",
    title: "Newton's Second Law",
    channel: "FuseSchool - Global Education",
    durationMs: 286_813,
    // Left in review so the demo can walk through publishing.
    publish: false,
    transcriptOrigin: "ASR",
  },
] as const;

const PROVENANCE = {
  label: "December 18, 2026 pilot replay",
  transcript: "faster-whisper small.en INT8 on CPU, word timestamps",
  frames: "360p, one frame every 2 s",
  describer: "qwen4-35b-a3b-ud-q4-k-m (local Seppia), thinking off",
  descriptions:
    "Qwen4 ten-second descriptions from saved frame notes + English captions",
  embedder:
    "tencent/WeMM-Embedding-Omni-0.9B @ 027287f (text and 1 fps audio+video)",
  windows: "20 s every 10 s",
  benchmark: "scripts/video-pilot/benchmark/platform/README.md",
};

type SegmentRow = {
  video: string;
  start: number;
  end: number;
  transcript: string;
  frame_seconds: number[];
  visual: string;
};
type DescriptionRow = {
  video: string;
  start: number;
  end: number;
  body: string;
};

function readJsonl<T>(file: string): T[] {
  return fs
    .readFileSync(path.join(PILOT, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function loadTags(): string[][] {
  const ranking = JSON.parse(
    fs.readFileSync(
      path.join(PILOT, "benchmark/platform/results/ranking.json"),
      "utf8",
    ),
  ) as Record<string, { labels?: string[] }>;
  const out: string[][] = [];
  for (let j = 0; j < 49; j++)
    out.push(ranking[`text/tags${j}.json`]?.labels ?? []);
  return out;
}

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
  for (const f of ["results/segments.jsonl", "results/descriptions.jsonl"]) {
    if (!fs.existsSync(path.join(PILOT, f)))
      throw new Error(`Pilot data missing: scripts/video-pilot/${f}`);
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

  const segments = readJsonl<SegmentRow>("results/segments.jsonl");
  const descriptions = readJsonl<DescriptionRow>("results/descriptions.jsonl");
  const tags = loadTags();
  // Row offsets of each video's windows in the pilot's vectors/tags (SOURCES order).
  const TAG_OFFSET: Record<string, number> = {
    hTz_rGP4v9Y: 0,
    iaauRiRX4do: 8,
    "0efXaBr_JcU": 21,
  };
  let windowIndex = 0;
  const created: Record<
    string,
    {
      materialId: string;
      revisionId: string;
      cues: { id: string; startMs: number }[];
    }
  > = {};

  for (const v of VIDEOS) {
    const cueRows = segments
      .filter((s) => s.video === v.id)
      .sort((a, b) => a.start - b.start);
    const descRows = descriptions
      .filter((d) => d.video === v.id)
      .sort((a, b) => a.start - b.start);
    if (cueRows.length !== descRows.length)
      throw new Error(`pilot rows disagree for ${v.id}`);

    const material = await prisma.learningMaterial.create({
      data: {
        sourceType: "YOUTUBE",
        teacherId: teacher.id,
        classId: physics.id,
        topicId: topic.id,
        title: v.title,
        originalName: `youtube:${v.id}`,
        mimeType: "video/youtube",
        sizeBytes: 0,
        storageKey: "",
        bucket: "",
        uploadStatus: "READY",
        processingStatus: "COMPLETED",
        classLinks: { create: { classId: physics.id } },
      },
    });
    const source = await prisma.videoSource.create({
      data: {
        materialId: material.id,
        youtubeId: v.id,
        channelTitle: v.channel,
        attribution: `${v.channel} · “${v.title}” on YouTube`,
        license: "Creative Commons Attribution (as reported by YouTube)",
        durationMs: v.durationMs,
        processingPermission: "AUDIOVISUAL",
        availability: "AVAILABLE",
        availabilityCheckedAt: new Date("2026-12-18T00:00:00Z"),
        dataOrigin: "PILOT_DEMO",
      },
    });
    const revision = await prisma.videoRevision.create({
      data: {
        sourceId: source.id,
        number: 1,
        youtubeId: v.id,
        durationMs: v.durationMs,
        coverage: "AUDIOVISUAL",
        status: v.publish ? "PUBLISHED" : "REVIEW",
        fingerprint: `pilot:${v.id}`,
        pipelineVersion: "pilot-2026-12-18",
        provenance: JSON.stringify(PROVENANCE),
        indexVersion: 1,
        approvedById: v.publish ? teacherUser.id : null,
        approvedAt: v.publish ? new Date() : null,
      },
    });
    await prisma.videoImport.create({
      data: {
        revisionId: revision.id,
        pipelineVersion: "pilot-2026-12-18",
        mode: "PILOT_REPLAY",
        status: "SUCCEEDED",
        stage: "REVIEW",
        attempts: 1,
        processedMs: v.durationMs,
        totalMs: v.durationMs,
        requestedById: teacherUser.id,
        finishedAt: new Date(),
      },
    });
    const cues: { id: string; startMs: number }[] = [];
    for (let i = 0; i < cueRows.length; i++) {
      const s = cueRows[i];
      const d = descRows[i];
      // Concept tags were assigned per 20 s window; attach to the window's first cue.
      const concepts =
        i < cueRows.length - 1 ? (tags[TAG_OFFSET[v.id] + i] ?? []) : [];
      const cue = await prisma.videoCue.create({
        data: {
          revisionId: revision.id,
          ordinal: i,
          startMs: Math.round(s.start * 1000),
          endMs: Math.min(v.durationMs, Math.round(s.end * 1000)),
          transcript: s.transcript.trim(),
          transcriptOrigin: v.transcriptOrigin,
          frameSeconds: JSON.stringify(s.frame_seconds),
          visualNotes: s.visual.trim(),
          onScreenText: JSON.stringify(extractOnScreenText(s.visual)),
          description: d.body.trim(),
          concepts: JSON.stringify(concepts),
        },
      });
      cues.push({ id: cue.id, startMs: cue.startMs });
    }
    for (let i = 0; i + 1 < descRows.length; i++) {
      await prisma.videoSegment.create({
        data: {
          revisionId: revision.id,
          ordinal: i,
          startMs: Math.round(descRows[i].start * 1000),
          endMs: Math.min(v.durationMs, Math.round(descRows[i + 1].end * 1000)),
          // Same text the pilot embedded and indexed: two consecutive descriptions.
          body: descRows[i].body + "\n" + descRows[i + 1].body,
        },
      });
    }
    windowIndex += descRows.length - 1;
    if (v.publish) {
      await prisma.videoSource.update({
        where: { id: source.id },
        data: { publishedRevisionId: revision.id, publishedAt: new Date() },
      });
    }
    created[v.id] = { materialId: material.id, revisionId: revision.id, cues };
  }
  if (windowIndex !== 49)
    throw new Error(`expected 49 windows, built ${windowIndex}`);

  // ── Staff work that makes the demo feel lived-in ─────────────────────────
  const bike = created["iaauRiRX4do"];
  const xray = created["hTz_rGP4v9Y"];
  const newton = created["0efXaBr_JcU"];
  await prisma.videoClip.createMany({
    data: [
      {
        materialId: bike.materialId,
        revisionId: bike.revisionId,
        classId: null,
        title: "Friction at the feet",
        explanation:
          "On the turntable the presenter can twist freely; on the floor, friction between his shoes and the ground stops the spin. Watch for the circles around his shoes.",
        startMs: 30_000,
        endMs: 70_000,
        concept: "Friction",
        status: "APPROVED",
        origin: "MANUAL",
        createdById: teacherUser.id,
        evidence: JSON.stringify(
          bike.cues
            .filter((c) => c.startMs >= 30_000 && c.startMs < 70_000)
            .map((c) => c.id),
        ),
      },
      {
        materialId: xray.materialId,
        revisionId: xray.revisionId,
        classId: physics.id,
        title: "Why bones cast a shadow",
        explanation:
          "Calcium makes bone denser than soft tissue, so it stops more X-rays and leaves a shadow on the film or sensor.",
        startMs: 38_000,
        endMs: 68_000,
        concept: "Radiation absorption",
        status: "APPROVED",
        origin: "MANUAL",
        createdById: teacherUser.id,
        evidence: JSON.stringify(
          xray.cues
            .filter((c) => c.startMs >= 30_000 && c.startMs < 70_000)
            .map((c) => c.id),
        ),
      },
    ],
  });
  const m4 = newton.cues.find((c) => c.startMs === 250_000);
  if (m4) {
    await prisma.videoAnnotation.create({
      data: {
        revisionId: newton.revisionId,
        cueId: m4.id,
        classId: null,
        authorUserId: teacherUser.id,
        kind: "NOTE",
        body: "Heads-up: the slide prints 25 kg, but 200 N ÷ 0.8 m/s² = 250 kg. Ask students to spot the slip.",
        startMs: 250_000,
        endMs: 270_000,
        visibility: "STUDENT",
      },
    });
  }
  const turntable = bike.cues.find((c) => c.startMs === 20_000);
  if (turntable) {
    await prisma.videoAnnotation.create({
      data: {
        revisionId: bike.revisionId,
        cueId: turntable.id,
        classId: physics.id,
        authorUserId: teacherUser.id,
        kind: "SYNONYM",
        body: "lazy susan, rotating stool, swivel platform",
        startMs: 20_000,
        endMs: 40_000,
        visibility: "STAFF",
      },
    });
  }
  await prisma.videoSuggestion.create({
    data: {
      classId: physics.id,
      contextKey: "friction",
      context: "Friction",
      revisionId: bike.revisionId,
      startMs: 30_000,
      endMs: 70_000,
      rank: 1,
      reason: "Pinned by the teacher for the friction unit.",
      decision: "PINNED",
      decidedById: teacherUser.id,
    },
  });
  await prisma.videoRevision.updateMany({
    where: {
      id: { in: [bike.revisionId, xray.revisionId, newton.revisionId] },
    },
    data: { indexVersion: { increment: 1 }, editVersion: { increment: 1 } },
  });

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
