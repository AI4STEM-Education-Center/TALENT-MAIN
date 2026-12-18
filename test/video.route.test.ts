import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/queue", async (orig) => ({
  ...(await orig<typeof import("@/lib/queue")>()),
  enqueueVideoImport: vi.fn(),
}));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { resetDb, createTeacher, createStudent, createClass } from "./db";
import { POST as CREATE_YOUTUBE } from "@/app/api/classes/[id]/materials/youtube/route";
import { GET as GET_CLIP } from "@/app/api/student/materials/[materialId]/clips/[clipId]/route";
import { POST as STUDENT_SEARCH } from "@/app/api/student/videos/search/route";
import { POST as STAFF_SEARCH } from "@/app/api/classes/[id]/videos/search/route";
import { GET as GET_STUDIO } from "@/app/api/classes/[id]/videos/[materialId]/route";
import { POST as CLAIM } from "@/app/api/internal/video/jobs/claim/route";
import { listClassMaterials } from "@/lib/learning-material";
import { listStudentMaterials } from "@/lib/student-content";
import { materialPrefixFromStorageKey } from "@/lib/storage";
import {
  claimImport,
  createYouTubeMaterial,
  finishImport,
  heartbeat,
  reconcileImports,
  submitBatch,
} from "@/lib/video/imports";
import { sha256Hex, signRequest } from "@/lib/video/signing";
import { staffScope, studentScope } from "@/lib/video/access";
import { searchVideoClips } from "@/lib/video/search";
import {
  createAnnotation,
  decideSuggestion,
  publishRevision,
} from "@/lib/video/studio";
import { _resetFtsForTests } from "@/lib/video/fts";
import { deleteVideoMaterial } from "@/lib/video/lifecycle";

const mockAuth = vi.mocked(auth);
const as = (id: string, role: "TEACHER" | "STUDENT" | "ADMIN") =>
  mockAuth.mockResolvedValue({ user: { id, role } } as never);
const json = (body: unknown) =>
  new Request("http://localhost/x", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const SECRET = "p".repeat(48);
const realFetch = globalThis.fetch;

beforeAll(() => {
  process.env.VIDEO_FEATURE_ENABLED = "true";
  process.env.VIDEO_PROCESSOR_SECRET = SECRET;
  process.env.APP_ENV = "dev";
  delete process.env.VIDEO_SEARCH_URL;
  delete process.env.VIDEO_RERANK_LOCAL_URL;
  // oEmbed: pretend every video is available; nothing leaves the test.
  globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
    if (String(url).startsWith("https://www.youtube.com/oembed"))
      return new Response(
        JSON.stringify({ title: "A lesson", author_name: "Channel" }),
        { status: 200 },
      );
    throw new Error(`unexpected fetch ${String(url)}`);
  }) as typeof fetch;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDb();
  _resetFtsForTests();
  mockAuth.mockReset();
});

/** A published lesson with two cues/one window, in one class. */
async function seedLesson(opts: { publish?: boolean } = {}) {
  const t = await createTeacher();
  const cls = await createClass(t.teacher.id);
  const { materialId } = await createYouTubeMaterial({
    ownerTeacherId: t.teacher.id,
    classId: cls.id,
    requestedByUserId: t.user.id,
    youtubeId: "iaauRiRX4do",
    title: "Spinning wheel",
    durationMs: 60_000,
    processingPermission: "AUDIOVISUAL",
    analyze: false,
  });
  const rev = await prisma.videoRevision.findFirstOrThrow({
    where: { source: { materialId } },
  });
  await prisma.videoCue.createMany({
    data: [
      {
        revisionId: rev.id,
        ordinal: 0,
        startMs: 0,
        endMs: 10_000,
        transcript: "the wheel spins",
        description:
          "A presenter holds a spinning bicycle wheel on a turntable.",
      },
      {
        revisionId: rev.id,
        ordinal: 1,
        startMs: 10_000,
        endMs: 20_000,
        transcript: "friction at the shoes",
        description:
          "On the floor, friction between his shoes and the ground stops the rotation.",
      },
    ],
  });
  await prisma.videoSegment.create({
    data: {
      revisionId: rev.id,
      ordinal: 0,
      startMs: 0,
      endMs: 20_000,
      body: "A presenter holds a spinning bicycle wheel on a turntable.\nOn the floor, friction between his shoes and the ground stops the rotation.",
    },
  });
  const clip = await prisma.videoClip.create({
    data: {
      materialId,
      revisionId: rev.id,
      title: "Friction",
      startMs: 5_000,
      endMs: 25_000,
      status: "APPROVED",
      createdById: t.user.id,
    },
  });
  if (opts.publish !== false)
    await publishRevision({
      materialId,
      revisionId: rev.id,
      userId: t.user.id,
    });
  return { ...t, cls, materialId, rev, clip };
}

describe("source-aware materials", () => {
  it("keeps YouTube rows out of the document list and S3 cleanup", async () => {
    const { cls } = await seedLesson();
    expect(await listClassMaterials(cls.id)).toEqual([]);
    expect(() => materialPrefixFromStorageKey("")).toThrow();
  });

  it("lists a video to enrolled students only once published", async () => {
    const draft = await seedLesson({ publish: false });
    const s = await createStudent();
    await prisma.classEnrollment.create({
      data: { classId: draft.cls.id, studentId: s.student.id },
    });
    expect(await listStudentMaterials(s.student.id)).toEqual([]);
    await publishRevision({
      materialId: draft.materialId,
      revisionId: draft.rev.id,
      userId: draft.user.id,
    });
    const list = await listStudentMaterials(s.student.id);
    expect(list).toHaveLength(1);
    expect(list[0].sourceType).toBe("YOUTUBE");
    expect(list[0].video?.youtubeId).toBe("iaauRiRX4do");
  });
});

describe("student clip access", () => {
  it("blocks playback, listing and search when the granting class is paused", async () => {
    const l = await seedLesson();
    const s = await createStudent();
    await prisma.classEnrollment.create({
      data: { classId: l.cls.id, studentId: s.student.id },
    });
    await prisma.class.update({
      where: { id: l.cls.id },
      data: { disabledAt: new Date() },
    });
    as(s.user.id, "STUDENT");
    expect(await listStudentMaterials(s.student.id)).toEqual([]);
    expect(
      (
        await GET_CLIP(new Request("http://localhost"), {
          params: Promise.resolve({
            materialId: l.materialId,
            clipId: l.clip.id,
          }),
        })
      ).status,
    ).toBe(404);
    expect(await studentScope(s.student.id, l.cls.id)).toBeNull();
  });

  it("serves an approved clip to an enrolled student and nothing to anyone else", async () => {
    const l = await seedLesson();
    const enrolled = await createStudent();
    const outsider = await createStudent();
    await prisma.classEnrollment.create({
      data: { classId: l.cls.id, studentId: enrolled.student.id },
    });
    const params = {
      params: Promise.resolve({ materialId: l.materialId, clipId: l.clip.id }),
    };

    as(enrolled.user.id, "STUDENT");
    const ok = await GET_CLIP(new Request("http://localhost"), params);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect((await ok.json()).clip).toMatchObject({
      startMs: 5_000,
      endMs: 25_000,
    });

    as(outsider.user.id, "STUDENT");
    const denied = await GET_CLIP(new Request("http://localhost"), params);
    expect(denied.status).toBe(404);
    expect(JSON.stringify(await denied.json())).not.toContain("Spinning");

    // Revoking the class grant hides the clip from the enrolled student too.
    await prisma.materialClass.deleteMany({
      where: { materialId: l.materialId },
    });
    as(enrolled.user.id, "STUDENT");
    expect(
      (await GET_CLIP(new Request("http://localhost"), params)).status,
    ).toBe(404);
  });

  it("hides a confirmed-removed source", async () => {
    const l = await seedLesson();
    const s = await createStudent();
    await prisma.classEnrollment.create({
      data: { classId: l.cls.id, studentId: s.student.id },
    });
    await prisma.videoSource.update({
      where: { materialId: l.materialId },
      data: { availability: "REMOVED" },
    });
    as(s.user.id, "STUDENT");
    const res = await GET_CLIP(new Request("http://localhost"), {
      params: Promise.resolve({ materialId: l.materialId, clipId: l.clip.id }),
    });
    expect(res.status).toBe(404);
  });
});

describe("teacher and admin creation", () => {
  it("lets the owner add a lesson and refuses another teacher", async () => {
    const owner = await createTeacher();
    const other = await createTeacher();
    const cls = await createClass(owner.teacher.id);
    const body = {
      url: "https://youtu.be/hTz_rGP4v9Y",
      title: "X-rays",
      durationMs: 88_956,
      processingPermission: "LINK_ONLY",
      analyze: false,
      shareConfirmed: true,
    };
    as(other.user.id, "TEACHER");
    expect(
      (
        await CREATE_YOUTUBE(json(body), {
          params: Promise.resolve({ id: cls.id }),
        })
      ).status,
    ).toBe(404);
    as(owner.user.id, "TEACHER");
    const res = await CREATE_YOUTUBE(json(body), {
      params: Promise.resolve({ id: cls.id }),
    });
    expect(res.status).toBe(201);
    const dup = await CREATE_YOUTUBE(json(body), {
      params: Promise.resolve({ id: cls.id }),
    });
    expect(dup.status).toBe(409);
  });

  it("requires rights confirmation to analyze and assigns admin-created lessons to the class owner", async () => {
    const owner = await createTeacher();
    const cls = await createClass(owner.teacher.id);
    const admin = await prisma.user.create({
      data: {
        email: "adm@x.invalid",
        username: "adm",
        hashedPassword: "x",
        firstName: "A",
        lastName: "D",
        role: "ADMIN",
      },
    });
    as(admin.id, "ADMIN");
    const base = {
      url: "hTz_rGP4v9Y",
      title: "X-rays",
      processingPermission: "AUDIOVISUAL",
      analyze: true,
      shareConfirmed: true,
    };
    expect(
      (
        await CREATE_YOUTUBE(json(base), {
          params: Promise.resolve({ id: cls.id }),
        })
      ).status,
    ).toBe(400);
    const res = await CREATE_YOUTUBE(json({ ...base, rightsConfirmed: true }), {
      params: Promise.resolve({ id: cls.id }),
    });
    expect(res.status).toBe(201);
    const { materialId, importId } = await res.json();
    const m = await prisma.learningMaterial.findUniqueOrThrow({
      where: { id: materialId },
    });
    expect(m.teacherId).toBe(owner.teacher.id);
    expect(importId).toBeTruthy();
  });
});

describe("import protocol", () => {
  async function queued() {
    const t = await createTeacher();
    const cls = await createClass(t.teacher.id);
    const r = await createYouTubeMaterial({
      ownerTeacherId: t.teacher.id,
      classId: cls.id,
      requestedByUserId: t.user.id,
      youtubeId: "hTz_rGP4v9Y",
      title: "X",
      durationMs: 30_000,
      processingPermission: "AUDIOVISUAL",
      analyze: true,
    });
    return { ...t, cls, ...r };
  }
  const cue = (i: number) => ({
    ordinal: i,
    startMs: i * 10_000,
    endMs: (i + 1) * 10_000,
    transcript: `t${i}`,
    description: `d${i}`,
  });

  it("leases, accepts idempotent batches, rejects conflicting ones and finishes into review", async () => {
    const q = await queued();
    const job = (await claimImport({ worker: "w", modes: ["PILOT_REPLAY"] }))!;
    expect(job.importId).toBe(q.importId);
    expect(
      await claimImport({ worker: "w2", modes: ["PILOT_REPLAY"] }),
    ).toBeNull();
    const items = [cue(0), cue(1), cue(2)];
    const checksum = sha256Hex(JSON.stringify(items));
    const lease = { importId: job.importId, leaseToken: job.leaseToken };
    expect(
      await submitBatch({
        ...lease,
        batchNo: 0,
        kind: "cues",
        items,
        checksum,
      }),
    ).toEqual({ duplicate: false, accepted: 3 });
    expect(
      await submitBatch({
        ...lease,
        batchNo: 0,
        kind: "cues",
        items,
        checksum,
      }),
    ).toEqual({ duplicate: true, accepted: 0 });
    const other = [cue(0)];
    await expect(
      submitBatch({
        ...lease,
        batchNo: 0,
        kind: "cues",
        items: other,
        checksum: sha256Hex(JSON.stringify(other)),
      }),
    ).rejects.toThrow(/different content/);
    await expect(
      submitBatch({
        ...lease,
        batchNo: 1,
        kind: "cues",
        items,
        checksum: "0".repeat(64),
      }),
    ).rejects.toThrow(/checksum/);
    const outOfRange = [{ ...cue(5) }];
    await expect(
      submitBatch({
        ...lease,
        batchNo: 2,
        kind: "cues",
        items: outOfRange,
        checksum: sha256Hex(JSON.stringify(outOfRange)),
      }),
    ).rejects.toThrow(/out of range/);
    await expect(
      finishImport({ ...lease, status: "SUCCEEDED" }),
    ).rejects.toThrow(/cues and segments/);
    const segs = [
      { ordinal: 0, startMs: 0, endMs: 20_000, body: "d0\nd1" },
      { ordinal: 1, startMs: 10_000, endMs: 30_000, body: "d1\nd2" },
    ];
    await submitBatch({
      ...lease,
      batchNo: 0,
      kind: "segments",
      items: segs,
      checksum: sha256Hex(JSON.stringify(segs)),
    });
    await expect(
      heartbeat({
        importId: job.importId,
        leaseToken: "stolen",
        stage: "INDEX",
      }),
    ).rejects.toThrow(/lease/);
    expect(
      await finishImport({
        ...lease,
        status: "SUCCEEDED",
        coverage: "AUDIOVISUAL",
      }),
    ).toEqual({ status: "SUCCEEDED" });
    const rev = await prisma.videoRevision.findUniqueOrThrow({
      where: { id: job.revisionId },
    });
    expect(rev.status).toBe("REVIEW");
    // A stale completion after success is refused.
    await expect(
      finishImport({ ...lease, status: "SUCCEEDED" }),
    ).rejects.toThrow();
  });

  it("returns expired leases to the queue and fails after the attempt cap", async () => {
    await queued();
    for (let attempt = 1; attempt <= 3; attempt++) {
      const job = (await claimImport({
        worker: "w",
        modes: ["PILOT_REPLAY"],
      }))!;
      expect(job).not.toBeNull();
      await prisma.videoImport.update({
        where: { id: job.importId },
        data: { leaseExpiresAt: new Date(Date.now() - 1000) },
      });
      expect(await reconcileImports()).toBe(1);
    }
    const imp = await prisma.videoImport.findFirstOrThrow();
    expect(imp.status).toBe("FAILED");
    expect(
      (
        await prisma.videoRevision.findUniqueOrThrow({
          where: { id: imp.revisionId },
        })
      ).status,
    ).toBe("FAILED");
  });

  it("requires a valid signature and the right environment on machine routes", async () => {
    await queued();
    const path = "/api/internal/video/jobs/claim";
    const send = (body: string, sig: string | null) =>
      CLAIM(
        new Request(`http://localhost${path}`, {
          method: "POST",
          headers: sig ? { "x-video-signature": sig } : {},
          body,
        }),
      );
    expect((await send('{"env":"dev"}', null)).status).toBe(401);
    const prodBody = '{"env":"prod","modes":["PILOT_REPLAY"]}';
    expect(
      (await send(prodBody, signRequest(SECRET, "POST", path, prodBody)))
        .status,
    ).toBe(409);
    const body = '{"env":"dev","modes":["PILOT_REPLAY"]}';
    const sig = signRequest(SECRET, "POST", path, body);
    const res = await send(body, sig);
    expect(res.status).toBe(200);
    expect((await res.json()).job.youtubeId).toBe("hTz_rGP4v9Y");
    expect((await send(body, sig)).status).toBe(401); // replayed nonce
  });
});

describe("class-scoped search and decisions", () => {
  it("applies a class synonym and a pin only inside that class", async () => {
    const l = await seedLesson();
    const otherClass = await createClass(l.teacher.id);
    await prisma.materialClass.create({
      data: { materialId: l.materialId, classId: otherClass.id },
    });
    await createAnnotation({
      materialId: l.materialId,
      classId: l.cls.id,
      userId: l.user.id,
      revisionId: l.rev.id,
      kind: "SYNONYM",
      body: "lazy susan",
      startMs: 0,
      endMs: 10_000,
    });
    const scopeA = (await staffScope(
      { id: l.user.id, role: "TEACHER" },
      l.cls.id,
    ))!;
    const scopeB = (await staffScope(
      { id: l.user.id, role: "TEACHER" },
      otherClass.id,
    ))!;
    const a = await searchVideoClips({
      scope: scopeA,
      query: "lazy susan",
      surface: "teacher",
      skipModels: true,
    });
    const b = await searchVideoClips({
      scope: scopeB,
      query: "lazy susan",
      surface: "teacher",
      skipModels: true,
    });
    expect(a.candidates).toHaveLength(1);
    expect(a.candidates[0].viaTeacherNote).toBe(true);
    expect(b.candidates).toHaveLength(0);
    // Vector paths degrade honestly when the model host is not configured.
    expect(a.diagnostics.text.status).toBe("unavailable");

    await decideSuggestion({
      classId: l.cls.id,
      userId: l.user.id,
      revisionId: l.rev.id,
      allowedRevisionIds: scopeA.revisions.map((r) => r.revisionId),
      context: "Friction",
      startMs: 0,
      endMs: 30_000,
      decision: "PINNED",
    });
    const pinnedA = await searchVideoClips({
      scope: scopeA,
      query: "friction shoes",
      context: "Friction",
      surface: "teacher",
      skipModels: true,
    });
    const pinnedB = await searchVideoClips({
      scope: scopeB,
      query: "friction shoes",
      context: "Friction",
      surface: "teacher",
      skipModels: true,
    });
    expect(pinnedA.candidates[0].pinned).toBe(true);
    expect(pinnedB.candidates[0].pinned).toBe(false);
  });

  it("never matches staff-only notes for students and needs evidence for a card", async () => {
    const l = await seedLesson();
    const s = await createStudent();
    await prisma.classEnrollment.create({
      data: { classId: l.cls.id, studentId: s.student.id },
    });
    await createAnnotation({
      materialId: l.materialId,
      classId: l.cls.id,
      userId: l.user.id,
      revisionId: l.rev.id,
      kind: "NOTE",
      body: "answer key zebra",
      startMs: 0,
      endMs: 10_000,
      visibility: "STAFF",
    });
    as(l.user.id, "TEACHER");
    const staff = await STAFF_SEARCH(json({ query: "zebra", fast: true }), {
      params: Promise.resolve({ id: l.cls.id }),
    });
    expect((await staff.json()).candidates).toHaveLength(1);
    as(s.user.id, "STUDENT");
    const student = await STUDENT_SEARCH(
      json({ classId: l.cls.id, query: "zebra" }),
    );
    expect(await student.json()).toMatchObject({ card: null });
    // No reranker/support check configured: an unpinned match without an
    // overlapping approved clip yields no automatic card. The seeded clip
    // (5–25 s) does cover the window, so it is offered with its explanation.
    const res = await STUDENT_SEARCH(
      json({ classId: l.cls.id, query: "friction shoes ground" }),
    );
    const body = await res.json();
    expect(body.card?.clipTitle).toBe("Friction");
    expect(JSON.stringify(body)).not.toContain("zebra");
  });
});

describe("studio access and deletion", () => {
  it("lets the owner and an admin open the studio but not another teacher", async () => {
    const l = await seedLesson();
    const other = await createTeacher();
    const admin = await prisma.user.create({
      data: {
        email: "a2@x.invalid",
        username: "a2",
        hashedPassword: "x",
        firstName: "A",
        lastName: "D",
        role: "ADMIN",
      },
    });
    const p = {
      params: Promise.resolve({ id: l.cls.id, materialId: l.materialId }),
    };
    as(l.user.id, "TEACHER");
    expect((await GET_STUDIO(new Request("http://localhost"), p)).status).toBe(
      200,
    );
    as(admin.id, "ADMIN");
    expect((await GET_STUDIO(new Request("http://localhost"), p)).status).toBe(
      200,
    );
    as(other.user.id, "TEACHER");
    expect((await GET_STUDIO(new Request("http://localhost"), p)).status).toBe(
      404,
    );
  });

  it("deletes a video and its derived rows without touching S3", async () => {
    const l = await seedLesson();
    await deleteVideoMaterial(l.materialId);
    expect(await prisma.videoSource.count()).toBe(0);
    expect(await prisma.videoCue.count()).toBe(0);
    expect(await prisma.videoClip.count()).toBe(0);
  });
});

describe("teacher physics demo", () => {
  it("is isolated per owner, dev-only and safe to repeat", async () => {
    const { POST } = await import("@/app/api/teacher/videos/demo/route");
    const request = () =>
      POST(
        new Request("https://dev.invalid/api/teacher/videos/demo", {
          method: "POST",
          headers: { "x-talent-demo": "physics" },
        }),
      );
    const t = await createTeacher();
    const other = await createTeacher();
    try {
      vi.stubEnv("S3_KEY_PREFIX", "dev/");
      vi.stubEnv("DEV_DATABASE_URL", process.env.DATABASE_URL);
      vi.stubEnv("APP_ENV", "prod");
      as(t.user.id, "TEACHER");
      expect((await request()).status).toBe(404);
      vi.stubEnv("APP_ENV", "dev");
      as(t.user.id, "ADMIN");
      expect((await request()).status).toBe(403);
      as(t.user.id, "TEACHER");
      const { classId } = await (await request()).json();
      expect(classId).toMatch(/^video-physics-/);
      expect(await (await request()).json()).toEqual({ classId });
      const scope = await staffScope(
        { id: t.user.id, role: "TEACHER" },
        classId,
      );
      expect(scope?.revisions).toHaveLength(3);
      expect(scope?.revisions.every((r) => r.published)).toBe(true);
      expect(
        await staffScope({ id: other.user.id, role: "TEACHER" }, classId),
      ).toBeNull();
      expect(await prisma.classEnrollment.count({ where: { classId } })).toBe(
        0,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
