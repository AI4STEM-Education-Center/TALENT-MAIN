import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import JSZip from "jszip";
import { readFile } from "node:fs/promises";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/storage", () => ({ getS3ObjectAsString: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  GET as GET_TAGS,
  POST as POST_TAG,
} from "@/app/api/admin/research-tags/route";
import {
  PATCH as PATCH_TAG,
  DELETE as DELETE_TAG,
} from "@/app/api/admin/research-tags/[id]/route";
import { PUT as PUT_ANNOTATION } from "@/app/api/admin/research-annotations/route";
import { GET as GET_STUDENTS } from "@/app/api/admin/students/route";
import { getAdminUsage, PAGE_SIZE } from "@/lib/admin-usage";
import { getAdminStudentProfile } from "@/lib/student-timeline-server";
import { createResearchExport } from "@/lib/research-export";
import {
  createAdmin,
  createClass,
  createPublishedQuiz,
  createStudent,
  createTeacher,
  resetDb,
} from "./db";

const mockAuth = vi.mocked(auth);

const asUser = (id: string, role: string) =>
  mockAuth.mockResolvedValue({ user: { id, role } } as never);

function req(url: string, init?: { method?: string; body?: string }) {
  return new NextRequest(url, init);
}

const tagParams = (id: string) => ({ params: Promise.resolve({ id }) });

async function createResearcher() {
  return prisma.user.create({
    data: {
      email: "researcher@test.edu",
      username: "researcher_annot",
      hashedPassword: "x",
      firstName: "Res",
      lastName: "Scientist",
      role: "RESEARCHER",
    },
  });
}

beforeEach(async () => {
  await resetDb();
  mockAuth.mockReset();
});

afterAll(async () => {
  await resetDb();
  await prisma.$disconnect();
});

describe("Research tags & annotations API + search/filter integration", () => {
  it("enforces RBAC across all roles (RESEARCHER creates tags & edits annotations; only ADMIN renames/deletes tags globally)", async () => {
    const admin = await createAdmin();
    const researcher = await createResearcher();
    const { user: teacherUser } = await createTeacher();
    const { user: studentUser, student } = await createStudent();

    // Unauthenticated -> 401
    mockAuth.mockResolvedValue(null as never);
    expect(
      (await GET_TAGS(req("http://localhost/api/admin/research-tags"))).status,
    ).toBe(401);
    expect(
      (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Follow-up", color: "blue" }),
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: student.id,
              description: "note",
              tagIds: [],
            }),
          }),
        )
      ).status,
    ).toBe(401);

    // TEACHER & STUDENT -> 403
    for (const actor of [
      { id: teacherUser.id, role: "TEACHER" },
      { id: studentUser.id, role: "STUDENT" },
    ]) {
      asUser(actor.id, actor.role);
      expect(
        (await GET_TAGS(req("http://localhost/api/admin/research-tags")))
          .status,
      ).toBe(403);
      expect(
        (
          await POST_TAG(
            req("http://localhost/api/admin/research-tags", {
              method: "POST",
              body: JSON.stringify({ name: "Follow-up" }),
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await PUT_ANNOTATION(
            req("http://localhost/api/admin/research-annotations", {
              method: "PUT",
              body: JSON.stringify({
                targetType: "STUDENT",
                targetId: student.id,
                description: "note",
                tagIds: [],
              }),
            }),
          )
        ).status,
      ).toBe(403);
    }

    // RESEARCHER -> can GET, POST tags, and PUT annotations, with private no-store headers
    asUser(researcher.id, "RESEARCHER");
    const createRes = await POST_TAG(
      req("http://localhost/api/admin/research-tags", {
        method: "POST",
        body: JSON.stringify({ name: "  Follow   Up ", color: "blue" }),
      }),
    );
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("cache-control")).toBe("private, no-store");
    const { tag } = await createRes.json();
    expect(tag).toMatchObject({ name: "Follow Up", color: "blue" });

    // Case-insensitive duplicate returns 409 with existingTag
    const dupRes = await POST_TAG(
      req("http://localhost/api/admin/research-tags", {
        method: "POST",
        body: JSON.stringify({ name: "follow up", color: "rose" }),
      }),
    );
    expect(dupRes.status).toBe(409);
    expect((await dupRes.json()).existingTag.id).toBe(tag.id);

    // RESEARCHER cannot globally rename or delete shared tags (ADMIN only)
    const patchAsResearcher = await PATCH_TAG(
      req(`http://localhost/api/admin/research-tags/${tag.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "Renamed" }),
      }),
      tagParams(tag.id),
    );
    expect(patchAsResearcher.status).toBe(403);

    const deleteAsResearcher = await DELETE_TAG(
      req(`http://localhost/api/admin/research-tags/${tag.id}`, {
        method: "DELETE",
      }),
      tagParams(tag.id),
    );
    expect(deleteAsResearcher.status).toBe(403);

    // RESEARCHER can annotate a student
    const putRes = await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: student.id,
          description: "Candidate for think-aloud interview",
          tagIds: [tag.id],
          expectedRevision: null,
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    expect(putRes.headers.get("cache-control")).toBe("private, no-store");
    const putBody = await putRes.json();
    expect(putBody.annotation.tags).toHaveLength(1);
    expect(putBody.annotation.description).toBe(
      "Candidate for think-aloud interview",
    );

    // ADMIN can globally rename & delete shared tags
    asUser(admin.id, "ADMIN");
    const patchAsAdmin = await PATCH_TAG(
      req(`http://localhost/api/admin/research-tags/${tag.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: "Interview Candidate", color: "emerald" }),
      }),
      tagParams(tag.id),
    );
    expect(patchAsAdmin.status).toBe(200);
    expect((await patchAsAdmin.json()).tag).toMatchObject({
      name: "Interview Candidate",
      color: "emerald",
    });

    const delAsAdmin = await DELETE_TAG(
      req(`http://localhost/api/admin/research-tags/${tag.id}`, {
        method: "DELETE",
      }),
      tagParams(tag.id),
    );
    expect(delAsAdmin.status).toBe(200);

    // Annotation with non-empty description survives tag deletion (with 0 tags)
    const remaining = await prisma.researchAnnotation.findUnique({
      where: {
        targetType_targetId: { targetType: "STUDENT", targetId: student.id },
      },
      include: { tags: true },
    });
    expect(remaining?.description).toBe("Candidate for think-aloud interview");
    expect(remaining?.tags).toHaveLength(0);

    // Audit logs were recorded
    const auditTypes = (
      await prisma.systemLog.findMany({
        where: { category: "AUDIT" },
        select: { type: true },
      })
    ).map((l) => l.type);
    expect(auditTypes).toEqual(
      expect.arrayContaining([
        "RESEARCH_TAG_CREATED",
        "RESEARCH_ANNOTATION_UPDATED",
        "RESEARCH_TAG_UPDATED",
        "RESEARCH_TAG_DELETED",
      ]),
    );
  });

  it("enforces validation, optimistic concurrency, diff-based tag attribution, and empty-annotation cleanup", async () => {
    const admin = await createAdmin();
    const researcher = await createResearcher();
    const { student } = await createStudent();

    asUser(researcher.id, "RESEARCHER");
    const t1 = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Tag One", color: "blue" }),
          }),
        )
      ).json()
    ).tag;
    const t2 = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Tag Two", color: "amber" }),
          }),
        )
      ).json()
    ).tag;

    // Invalid payloads & missing target
    expect(
      (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: "nonexistent-student",
              description: "hi",
              tagIds: [],
            }),
          }),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: student.id,
              description: "bad\u0000byte",
              tagIds: [],
            }),
          }),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: student.id,
              description: "ok",
              tagIds: ["missing-tag"],
            }),
          }),
        )
      ).status,
    ).toBe(400);

    // Initial save by researcher with t1
    const firstSave = await (
      await PUT_ANNOTATION(
        req("http://localhost/api/admin/research-annotations", {
          method: "PUT",
          body: JSON.stringify({
            targetType: "STUDENT",
            targetId: student.id,
            description: "",
            tagIds: [t1.id],
            expectedRevision: null,
          }),
        }),
      )
    ).json();
    const rev1 = firstSave.annotation.revision;
    expect(rev1).toMatch(/:1$/);

    // Admin adds t2 using current expectedRevision -> succeeds and preserves researcher's createdById on t1
    asUser(admin.id, "ADMIN");
    const secondSave = await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: student.id,
          description: "",
          tagIds: [t1.id, t2.id],
          expectedRevision: rev1,
        }),
      }),
    );
    expect(secondSave.status).toBe(200);
    const rev2 = (await secondSave.json()).annotation.revision;
    expect(rev2).toMatch(/:2$/);

    const links = await prisma.researchAnnotationTag.findMany();
    expect(links.find((l) => l.tagId === t1.id)?.createdById).toBe(
      researcher.id,
    );
    expect(links.find((l) => l.tagId === t2.id)?.createdById).toBe(admin.id);

    // Researcher tries to save with stale rev1 -> 409 Conflict with currentAnnotation
    asUser(researcher.id, "RESEARCHER");
    const staleRes = await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: student.id,
          description: "stale overwrite attempt",
          tagIds: [t1.id],
          expectedRevision: rev1,
        }),
      }),
    );
    expect(staleRes.status).toBe(409);
    const staleBody = await staleRes.json();
    expect(staleBody.currentAnnotation.revision).toBe(rev2);
    expect(
      staleBody.currentAnnotation.tags.map((t: { id: string }) => t.id).sort(),
    ).toEqual([t1.id, t2.id].sort());

    // Deleting both tags when description is empty cleans up the orphan ResearchAnnotation row
    asUser(admin.id, "ADMIN");
    await DELETE_TAG(
      req(`http://localhost/api/admin/research-tags/${t1.id}`, {
        method: "DELETE",
      }),
      tagParams(t1.id),
    );
    expect(await prisma.researchAnnotation.count()).toBe(1);

    // Deleting t1 bumped surviving annotation version from 2 -> 3, so a stale
    // editor referencing deleted t1 with rev2 gets 409 (not 400)!
    asUser(researcher.id, "RESEARCHER");
    const staleAfterTagDelete = await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: student.id,
          description: "edit after global tag delete",
          tagIds: [t1.id, t2.id],
          expectedRevision: rev2,
        }),
      }),
    );
    expect(staleAfterTagDelete.status).toBe(409);
    expect(
      (await staleAfterTagDelete.json()).currentAnnotation.revision,
    ).toMatch(/:3$/);

    asUser(admin.id, "ADMIN");
    await DELETE_TAG(
      req(`http://localhost/api/admin/research-tags/${t2.id}`, {
        method: "DELETE",
      }),
      tagParams(t2.id),
    );
    expect(await prisma.researchAnnotation.count()).toBe(0);

    // Frozen-clock & clear-then-recreate lifecycle concurrency tests
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00.000Z"));
    try {
      const t3 = (
        await (
          await POST_TAG(
            req("http://localhost/api/admin/research-tags", {
              method: "POST",
              body: JSON.stringify({ name: "Temp", color: "slate" }),
            }),
          )
        ).json()
      ).tag;
      const saved = await (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: student.id,
              description: "temp note",
              tagIds: [t3.id],
              expectedRevision: null,
            }),
          }),
        )
      ).json();
      const firstCreatedRev = saved.annotation.revision;
      expect(firstCreatedRev).toMatch(/:1$/);

      const frozenConflict = await PUT_ANNOTATION(
        req("http://localhost/api/admin/research-annotations", {
          method: "PUT",
          body: JSON.stringify({
            targetType: "STUDENT",
            targetId: student.id,
            description: "same-ms stale write",
            tagIds: [t3.id],
            expectedRevision: null,
          }),
        }),
      );
      expect(frozenConflict.status).toBe(409);

      // Clear annotation -> deletes row
      const cleared = await PUT_ANNOTATION(
        req("http://localhost/api/admin/research-annotations", {
          method: "PUT",
          body: JSON.stringify({
            targetType: "STUDENT",
            targetId: student.id,
            description: "   ",
            tagIds: [],
            expectedRevision: firstCreatedRev,
          }),
        }),
      );
      expect(cleared.status).toBe(200);
      expect(await prisma.researchAnnotation.count()).toBe(0);

      // Recreate annotation -> gets a NEW id:1 revision so stale editor holding
      // firstCreatedRev still gets 409 Conflict instead of overwriting!
      const recreated = await (
        await PUT_ANNOTATION(
          req("http://localhost/api/admin/research-annotations", {
            method: "PUT",
            body: JSON.stringify({
              targetType: "STUDENT",
              targetId: student.id,
              description: "replacement note",
              tagIds: [t3.id],
              expectedRevision: null,
            }),
          }),
        )
      ).json();
      expect(recreated.annotation.revision).not.toBe(firstCreatedRev);

      const staleAfterRecreate = await PUT_ANNOTATION(
        req("http://localhost/api/admin/research-annotations", {
          method: "PUT",
          body: JSON.stringify({
            targetType: "STUDENT",
            targetId: student.id,
            description: "stale overwrite across clear+recreate",
            tagIds: [t3.id],
            expectedRevision: firstCreatedRev,
          }),
        }),
      );
      expect(staleAfterRecreate.status).toBe(409);
      expect(
        (await staleAfterRecreate.json()).currentAnnotation.description,
      ).toBe("replacement note");

      // Clean up recreated annotation
      await PUT_ANNOTATION(
        req("http://localhost/api/admin/research-annotations", {
          method: "PUT",
          body: JSON.stringify({
            targetType: "STUDENT",
            targetId: student.id,
            description: "",
            tagIds: [],
            expectedRevision: recreated.annotation.revision,
          }),
        }),
      );
    } finally {
      vi.useRealTimers();
    }

    // Concurrent unrelated rolling-back transactions (like password reset) and
    // missing-tag deletes never roll back concurrent tag creations!
    const concurrentRuns = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        Promise.all([
          prisma
            .$transaction(async (tx) => {
              await tx.systemLog.create({
                data: {
                  category: "AUDIT",
                  type: "UNRELATED_TX_ROLLBACK_TEST",
                  severity: "INFO",
                  message: `rollback-${idx}`,
                },
              });
              throw new Error("simulated unrelated rollback");
            })
            .catch(() => "rolled_back"),
          DELETE_TAG(
            req(`http://localhost/api/admin/research-tags/missing-${idx}`, {
              method: "DELETE",
            }),
            tagParams(`missing-${idx}`),
          ),
          POST_TAG(
            req("http://localhost/api/admin/research-tags", {
              method: "POST",
              body: JSON.stringify({
                name: `Concurrent Tag ${idx}`,
                color: "blue",
              }),
            }),
          ),
        ]),
      ),
    );
    for (const [txState, delRes, createRes] of concurrentRuns) {
      expect(txState).toBe("rolled_back");
      expect(delRes.status).toBe(404);
      expect(createRes.status).toBe(201);
    }
    expect(
      await prisma.researchTag.count({
        where: { name: { startsWith: "Concurrent Tag " } },
      }),
    ).toBe(10);
    expect(
      await prisma.systemLog.count({
        where: { type: "UNRELATED_TX_ROLLBACK_TEST" },
      }),
    ).toBe(0);
  });

  it("preserves usage annotations across quiz attempt completion and supports filtering, Unicode search, and >1000 scale pagination", async () => {
    const researcher = await createResearcher();
    const { teacher } = await createTeacher();
    const cls = await createClass(teacher.id, "PHYS 1111");
    const { quiz } = await createPublishedQuiz({
      classId: cls.id,
      teacherId: teacher.id,
    });
    const { student: s1 } = await createStudent({ email: "one@test.edu" });
    const { student: s2 } = await createStudent({ email: "two@test.edu" });

    asUser(researcher.id, "RESEARCHER");
    const tagOutlier = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Outlier", color: "rose" }),
          }),
        )
      ).json()
    ).tag;
    const tagFollowUp = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "École Check", color: "cyan" }),
          }),
        )
      ).json()
    ).tag;

    // 1. In-progress quiz attempt annotated BEFORE submission
    const attempt = await prisma.quizAttempt.create({
      data: {
        studentId: s1.id,
        classId: cls.id,
        quizId: quiz.id,
        completedAt: null,
      },
    });
    const saveAttemptAnnot = await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "USAGE_QUIZ_ATTEMPT",
          targetId: attempt.id,
          description: "Observed École strategy with 100%_confidence",
          tagIds: [tagOutlier.id, tagFollowUp.id],
          expectedRevision: null,
        }),
      }),
    );
    expect(saveAttemptAnnot.status).toBe(200);

    // Visible in in-progress attempts with scoped tag count = 1, results count = 0
    const inProgUsage = await getAdminUsage({
      kind: "attempts",
      tagId: tagOutlier.id,
    });
    expect(inProgUsage.total).toBe(1);
    expect(inProgUsage.records[0].annotationTargetId).toBe(attempt.id);
    expect(inProgUsage.records[0].annotation.tags).toHaveLength(2);
    expect(inProgUsage.tags.find((t) => t.id === tagOutlier.id)?.count).toBe(1);
    expect(
      (await getAdminUsage({ kind: "results" })).tags.find(
        (t) => t.id === tagOutlier.id,
      )?.count,
    ).toBe(0);

    // Student submits quiz -> QuizAttempt completes & ExamResult is created
    const now = new Date();
    await prisma.quizAttempt.update({
      where: { id: attempt.id },
      data: { completedAt: now, score: 92 },
    });
    await prisma.examResult.create({
      data: {
        quizAttemptId: attempt.id,
        studentId: s1.id,
        classId: cls.id,
        quizId: quiz.id,
        studentName: "One Student",
        className: cls.name,
        topicName: "Mechanics",
        quizName: quiz.name,
        score: 92,
        correctCount: 9,
        totalCount: 10,
        completedAt: now,
        reviewSnapshot: "{}",
      },
    });

    // Annotation seamlessly appears on Completed quizzes tab and drops from In-progress tab!
    expect((await getAdminUsage({ kind: "attempts" })).total).toBe(0);
    const resultsByAllTags = await getAdminUsage({
      kind: "results",
      tagId: `${tagOutlier.id},${tagFollowUp.id}`,
      tagMatch: "all",
      hasDescription: "1",
    });
    expect(resultsByAllTags.total).toBe(1);
    expect(resultsByAllTags.records[0].annotation.description).toContain(
      "École strategy",
    );
    expect(
      resultsByAllTags.tags.find((t) => t.id === tagOutlier.id)?.count,
    ).toBe(1);

    // Unicode case-insensitive + NFC/NFD search + literal LIKE wildcard escaping
    expect(
      (await getAdminUsage({ kind: "results", q: "école strategy" })).total,
    ).toBe(1);
    expect(
      (await getAdminUsage({ kind: "results", q: "e\u0301cole strategy" }))
        .total,
    ).toBe(1);
    expect(
      (await getAdminUsage({ kind: "results", q: "école check" })).total,
    ).toBe(1);
    expect(
      (await getAdminUsage({ kind: "results", q: "100%_conf" })).total,
    ).toBe(1);
    expect(
      (await getAdminUsage({ kind: "results", q: "100X_conf" })).total,
    ).toBe(0);

    // 2. Scale test: >1,000 tagged simulation sessions paginate in SQL without P2029 overflow
    const sims = Array.from({ length: 1020 }, (_, idx) => ({
      id: `sim-scale-${String(idx).padStart(4, "0")}`,
      simulationId: "sim-1",
      studentId: idx % 2 === 0 ? s1.id : s2.id,
      surface: "library",
      startedAt: new Date(Date.UTC(2026, 5, 1) + idx * 1000),
    }));
    await prisma.simulationSession.createMany({ data: sims });
    const annotRows = sims.map((sim, idx) => ({
      id: `ann-scale-${idx}`,
      targetType: "USAGE_SIMULATION",
      targetId: sim.id,
      description: "",
      descriptionNormalized: "",
    }));
    await prisma.researchAnnotation.createMany({ data: annotRows });
    await prisma.researchAnnotationTag.createMany({
      data: annotRows.map((a) => ({
        annotationId: a.id,
        tagId: tagOutlier.id,
      })),
    });

    const simPage = await getAdminUsage({
      kind: "simulations",
      tagId: tagOutlier.id,
      page: "2",
    });
    expect(simPage.total).toBe(1020);
    expect(simPage.records).toHaveLength(PAGE_SIZE);
    expect(simPage.tags.find((t) => t.id === tagOutlier.id)?.count).toBe(1020);
  });

  it("filters and searches students by tags and descriptions on /api/admin/students and exports annotations in research archives", async () => {
    const researcher = await createResearcher();
    const { student: s1 } = await createStudent({ email: "alpha@test.edu" });
    const { student: s2 } = await createStudent({ email: "beta@test.edu" });
    const { student: s3 } = await createStudent({ email: "gamma@test.edu" });

    asUser(researcher.id, "RESEARCHER");
    const tA = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Cohort A", color: "blue" }),
          }),
        )
      ).json()
    ).tag;
    const tB = (
      await (
        await POST_TAG(
          req("http://localhost/api/admin/research-tags", {
            method: "POST",
            body: JSON.stringify({ name: "Think-Aloud", color: "violet" }),
          }),
        )
      ).json()
    ).tag;

    await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: s1.id,
          description: "High École engagement in optics",
          tagIds: [tA.id, tB.id],
          expectedRevision: null,
        }),
      }),
    );
    await PUT_ANNOTATION(
      req("http://localhost/api/admin/research-annotations", {
        method: "PUT",
        body: JSON.stringify({
          targetType: "STUDENT",
          targetId: s2.id,
          description: "",
          tagIds: [tA.id],
          expectedRevision: null,
        }),
      }),
    );

    // Filter by ANY of tA, tB -> s1 and s2 (excludes s3)
    const anyRes = await GET_STUDENTS(
      req(
        `http://localhost/api/admin/students?tagId=${tA.id},${tB.id}&tagMatch=any`,
      ),
    );
    expect(anyRes.status).toBe(200);
    const anyBody = await anyRes.json();
    expect(
      anyBody.items.map((i: { studentId: string }) => i.studentId).sort(),
    ).toEqual([s1.id, s2.id].sort());
    expect(
      anyBody.filters.tags.find((t: { id: string }) => t.id === tA.id)?.count,
    ).toBe(2);

    // Filter by ALL of tA, tB -> only s1
    const allRes = await GET_STUDENTS(
      req(
        `http://localhost/api/admin/students?tagId=${tA.id},${tB.id}&tagMatch=all`,
      ),
    );
    expect(
      (await allRes.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.id]);

    // Filter by hasDescription=1 -> only s1
    const descRes = await GET_STUDENTS(
      req("http://localhost/api/admin/students?hasDescription=1"),
    );
    expect(
      (await descRes.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.id]);

    // Search q matches Unicode description and tag name
    const byDesc = await GET_STUDENTS(
      req(
        `http://localhost/api/admin/students?q=${encodeURIComponent("école engagement")}`,
      ),
    );
    expect(
      (await byDesc.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.id]);

    const byTagName = await GET_STUDENTS(
      req("http://localhost/api/admin/students?q=think-aloud"),
    );
    expect(
      (await byTagName.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.id]);

    // Strict API validation rejects malformed tagMatch and hasDescription
    expect(
      (
        await GET_STUDENTS(
          req("http://localhost/api/admin/students?tagMatch=xor"),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await GET_STUDENTS(
          req("http://localhost/api/admin/students?hasDescription=maybe"),
        )
      ).status,
    ).toBe(400);

    // Individual student profile includes annotation
    const profile = await getAdminStudentProfile(s1.id);
    expect(profile?.profile.annotation.description).toBe(
      "High École engagement in optics",
    );
    expect(profile?.profile.annotation.tags).toHaveLength(2);

    // Research export (researcher audience) includes all 3 annotation CSVs without internal search columns
    const archive = await createResearchExport(researcher.id, undefined, {
      audience: "researcher",
    });
    try {
      const zip = await JSZip.loadAsync(await readFile(archive.path));
      const tagCsv = await zip.file("research_tag.csv")!.async("string");
      const annCsv = await zip.file("research_annotation.csv")!.async("string");
      const linkCsv = await zip
        .file("research_annotation_tag.csv")!
        .async("string");
      expect(tagCsv).toContain("Cohort A");
      expect(tagCsv).not.toContain("normalizedName");
      expect(annCsv).toContain("High École engagement in optics");
      expect(annCsv).not.toContain("descriptionNormalized");
      expect(linkCsv).toContain(tA.id);
    } finally {
      await archive.cleanup();
    }
  });
});
