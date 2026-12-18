import type { Prisma } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";
import { extractOnScreenText } from "../src/lib/video/core";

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

/** Only inserts sample data into the caller's dedicated, empty class. */
export async function seedPhysicsLessons(
  prisma: Prisma.TransactionClient,
  teacher: { id: string },
  teacherUser: { id: string },
  physics: { id: string },
  topic: { id: string },
  publishAll: boolean,
) {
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
    const publish = publishAll || v.publish;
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
        status: publish ? "PUBLISHED" : "REVIEW",
        fingerprint: `pilot:${v.id}`,
        pipelineVersion: "pilot-2026-12-18",
        provenance: JSON.stringify(PROVENANCE),
        indexVersion: 1,
        approvedById: publish ? teacherUser.id : null,
        approvedAt: publish ? new Date() : null,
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
    if (publish) {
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
        materialId: newton.materialId,
        revisionId: newton.revisionId,
        classId: physics.id,
        title: "From grams to newtons",
        explanation:
          "Convert the toy's mass from 800 g to 0.8 kg, then multiply by 8.2 m/s² to get 6.56 N.",
        startMs: 220_000,
        endMs: 250_000,
        concept: "Force and mass",
        status: "APPROVED",
        origin: "MANUAL",
        createdById: teacherUser.id,
        evidence: JSON.stringify(
          newton.cues
            .filter((c) => c.startMs >= 220_000 && c.startMs < 250_000)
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

  return created;
}
