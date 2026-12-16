import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));

import { GET as GET_STUDENTS } from "@/app/api/admin/students/route";
import { POST as LOOKUP_STUDENT } from "@/app/api/admin/students/lookup/route";
import { GET as GET_TIMELINE } from "@/app/api/admin/students/[studentId]/timeline/route";
import { GET as GET_EVENT_DETAIL } from "@/app/api/admin/students/[studentId]/events/[source]/[eventId]/route";
import { listSessionRecordingsPage } from "@/lib/session-recording-server";
import { getAdminStudentProfile } from "@/lib/student-timeline-server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  createAdmin,
  createClass,
  createStudent,
  createTeacher,
  resetDb,
} from "./db";

const mockAuth = vi.mocked(auth);

const asUser = (id: string, role: string) =>
  mockAuth.mockResolvedValue({ user: { id, role } } as never);

const T0 = Date.UTC(2026, 10, 15, 14, 0, 0);

async function createResearcher() {
  return prisma.user.create({
    data: {
      email: "researcher@test.edu",
      username: "researcher_test",
      hashedPassword: "x",
      firstName: "Res",
      lastName: "Scientist",
      role: "RESEARCHER",
    },
  });
}

function req(url: string, init?: { method?: string; body?: string }) {
  return new NextRequest(url, init);
}

beforeEach(async () => {
  await resetDb();
  mockAuth.mockReset();
});

afterAll(async () => {
  await resetDb();
});

describe("Admin & Researcher Student Explorer + Timeline API", () => {
  it("enforces RBAC across all 4 roles and unauthenticated callers with no-store headers", async () => {
    const admin = await createAdmin();
    const researcher = await createResearcher();
    const { user: teacherUser } = await createTeacher();
    const { user: studentUser, student } = await createStudent();

    // Unauthenticated → 401
    mockAuth.mockResolvedValue(null as never);
    expect(
      (await GET_STUDENTS(req("http://localhost/api/admin/students"))).status,
    ).toBe(401);
    expect(
      (
        await LOOKUP_STUDENT(
          req("http://localhost/api/admin/students/lookup", {
            method: "POST",
            body: JSON.stringify({ identifier: "S-123" }),
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await GET_TIMELINE(
          req(`http://localhost/api/admin/students/${student.id}/timeline`),
          { params: Promise.resolve({ studentId: student.id }) },
        )
      ).status,
    ).toBe(401);

    // TEACHER & STUDENT → 403
    for (const actor of [
      { id: teacherUser.id, role: "TEACHER" },
      { id: studentUser.id, role: "STUDENT" },
    ]) {
      asUser(actor.id, actor.role);
      expect(
        (await GET_STUDENTS(req("http://localhost/api/admin/students"))).status,
      ).toBe(403);
      expect(
        (
          await GET_TIMELINE(
            req(`http://localhost/api/admin/students/${student.id}/timeline`),
            { params: Promise.resolve({ studentId: student.id }) },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await GET_EVENT_DETAIL(
            req(
              `http://localhost/api/admin/students/${student.id}/events/message/m1`,
            ),
            {
              params: Promise.resolve({
                studentId: student.id,
                source: "message",
                eventId: "m1",
              }),
            },
          )
        ).status,
      ).toBe(403);
    }

    // ADMIN & RESEARCHER → 200 + private, no-store
    for (const actor of [
      { id: admin.id, role: "ADMIN" },
      { id: researcher.id, role: "RESEARCHER" },
    ]) {
      asUser(actor.id, actor.role);
      const dirRes = await GET_STUDENTS(
        req("http://localhost/api/admin/students"),
      );
      expect(dirRes.status).toBe(200);
      expect(dirRes.headers.get("cache-control")).toBe("private, no-store");

      const tlRes = await GET_TIMELINE(
        req(`http://localhost/api/admin/students/${student.id}/timeline`),
        { params: Promise.resolve({ studentId: student.id }) },
      );
      expect(tlRes.status).toBe(200);
      expect(tlRes.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("validates strict API parameters and returns 400/404 appropriately", async () => {
    const admin = await createAdmin();
    asUser(admin.id, "ADMIN");

    expect(
      (
        await GET_STUDENTS(
          req("http://localhost/api/admin/students?feature=not_a_feature"),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await GET_TIMELINE(
          req("http://localhost/api/admin/students/nonexistent/timeline"),
          { params: Promise.resolve({ studentId: "nonexistent" }) },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await GET_TIMELINE(
          req("http://localhost/api/admin/students/stu/timeline?cursor=bad"),
          { params: Promise.resolve({ studentId: "stu" }) },
        )
      ).status,
    ).toBe(400);
  });

  it("filters students by participated quizzes (ANY/ALL), used features, active consent, and research exclusion", async () => {
    const admin = await createAdmin();
    const { teacher } = await createTeacher();
    const clsActive = await createClass(teacher.id, "PHYS 1111");
    const clsExcluded = await prisma.class.create({
      data: {
        name: "Excluded Lab",
        teacherId: teacher.id,
        researchExcluded: true,
      },
    });
    const quizA = await prisma.quiz.create({
      data: { name: "Kinematics", teacherId: teacher.id },
    });
    const quizB = await prisma.quiz.create({
      data: { name: "Forces", teacherId: teacher.id },
    });

    const s1 = await createStudent({
      email: "alice@test.edu",
      username: "alice_a",
    });
    const s2 = await createStudent({
      email: "bob@test.edu",
      username: "bob_b",
    });
    const s3 = await createStudent({
      email: "cara@test.edu",
      username: "cara_g",
    });

    // s1: mixed enrollment (1 active + 1 excluded → NOT prompt-exempt), took Quiz A + Quiz B + Simulation + Replay
    // s2: only excluded class (prompt-exempt), only took single-question coach practice on Quiz A (should NOT match quizId=quizA)
    // s3: active class, took Quiz A (completed without ExamResult snapshot!), old superseded consent AGREE
    await prisma.classEnrollment.createMany({
      data: [
        { classId: clsActive.id, studentId: s1.student.id },
        { classId: clsExcluded.id, studentId: s1.student.id },
        { classId: clsExcluded.id, studentId: s2.student.id },
        { classId: clsActive.id, studentId: s3.student.id },
      ],
    });

    // Consent versions: v1 (inactive) + v2 (active)
    const formV1 = await prisma.consentFormVersion.create({
      data: {
        role: "STUDENT",
        version: "v1",
        title: "Old Form",
        bodyHtml: "<p>v1</p>",
        isActive: false,
      },
    });
    const formV2 = await prisma.consentFormVersion.create({
      data: {
        role: "STUDENT",
        version: "v2",
        title: "Current Form",
        bodyHtml: "<p>v2</p>",
        isActive: true,
      },
    });
    await prisma.consentRecord.createMany({
      data: [
        {
          userId: s1.user.id,
          role: "STUDENT",
          formVersionId: formV2.id,
          decision: "AGREE",
          ugaId: "811000111",
          signatureTypedName: "Alice Alpha",
          ipAddress: "127.0.0.1",
          userAgent: "ua",
          deviceType: "desktop",
          signerNameSnapshot: "Alice Alpha",
          signerEmailSnapshot: s1.user.email,
        },
        {
          // Superseded AGREE on old form only → current consent must be NONE!
          userId: s3.user.id,
          role: "STUDENT",
          formVersionId: formV1.id,
          decision: "AGREE",
          signatureTypedName: "Cara Gamma",
          ipAddress: "127.0.0.1",
          userAgent: "ua",
          deviceType: "desktop",
          signerNameSnapshot: "Cara Gamma",
          signerEmailSnapshot: s3.user.email,
        },
      ],
    });

    await prisma.studentStudyCode.create({
      data: { userId: s1.user.id, studyCode: "S-ALICE1" },
    });

    // s1 took Quiz A (with ExamResult) and Quiz B (active linked alternative retake)
    const attA = await prisma.quizAttempt.create({
      data: {
        studentId: s1.student.id,
        classId: clsActive.id,
        quizId: quizA.id,
        score: 90,
        startedAt: new Date(T0),
        completedAt: new Date(T0 + 60_000),
      },
    });
    await prisma.examResult.create({
      data: {
        quizAttemptId: attA.id,
        studentId: s1.student.id,
        classId: clsActive.id,
        quizId: quizA.id,
        studentName: "Alice Alpha",
        className: clsActive.name,
        topicName: "Mechanics",
        quizName: quizA.name,
        score: 90,
        correctCount: 9,
        totalCount: 10,
        completedAt: new Date(T0 + 60_000),
        reviewSnapshot: "{}",
      },
    });

    // Active linked alternative retake on Quiz B (should not duplicate!)
    const attB = await prisma.quizAttempt.create({
      data: {
        studentId: s1.student.id,
        classId: clsActive.id,
        quizId: quizB.id,
        practiceVersionId: "pv-1",
        practiceVersionName: "Alt V1",
        startedAt: new Date(T0 + 120_000),
        completedAt: null,
      },
    });
    await prisma.quizPracticeAttempt.create({
      data: {
        studentId: s1.student.id,
        classId: clsActive.id,
        quizId: quizB.id,
        versionId: "pv-1",
        versionName: "Alt V1",
        quizAttemptId: attB.id,
        questions: "[]",
        startedAt: new Date(T0 + 120_000),
      },
    });

    // s1 simulation + replay
    await prisma.simulationSession.create({
      data: {
        simulationId: "sim-1",
        studentId: s1.student.id,
        classId: clsActive.id,
        quizId: quizA.id,
        surface: "quiz_results",
        startedAt: new Date(T0 + 70_000),
        dwellMs: 25_000,
        activeMs: 20_000,
      },
    });
    await prisma.sessionRecording.create({
      data: {
        id: "11111111-2222-4333-8444-555555555555",
        studentId: s1.student.id,
        startedAt: new Date(T0),
        lastEventAt: new Date(T0 + 100_000),
        entryPath: `/student/classes/${clsActive.id}/quiz/${quizA.id}`,
        areas: ",quiz,simulation,",
        userAgent: "ua",
        deviceType: "desktop",
        viewportWidth: 1280,
        viewportHeight: 720,
      },
    });

    // s2: single-question coach practice ONLY on Quiz A
    await prisma.quizPracticeAttempt.create({
      data: {
        studentId: s2.student.id,
        classId: clsExcluded.id,
        quizId: quizA.id,
        versionId: "pv-coach",
        versionName: "Alt V1 (Coach practice)",
        quizAttemptId: null,
        questions: "[]",
        score: 100,
        startedAt: new Date(T0 + 10_000),
        completedAt: new Date(T0 + 20_000),
      },
    });

    // s3: completed Quiz A with NO ExamResult snapshot
    await prisma.quizAttempt.create({
      data: {
        studentId: s3.student.id,
        classId: clsActive.id,
        quizId: quizA.id,
        score: 75,
        startedAt: new Date(T0 + 5_000),
        completedAt: new Date(T0 + 40_000),
      },
    });

    asUser(admin.id, "ADMIN");

    // 1. Quiz A participation: includes s1 and s3, EXCLUDES s2 (single-question coach practice only)
    const quizARes = await GET_STUDENTS(
      req(`http://localhost/api/admin/students?quizId=${quizA.id}`),
    );
    const quizABody = await quizARes.json();
    expect(
      quizABody.items.map((i: { studentId: string }) => i.studentId).sort(),
    ).toEqual([s1.student.id, s3.student.id].sort());

    // 2. Quiz A AND Quiz B (quizMatch=all): only s1
    const quizAllRes = await GET_STUDENTS(
      req(
        `http://localhost/api/admin/students?quizId=${quizA.id},${quizB.id}&quizMatch=all`,
      ),
    );
    const quizAllBody = await quizAllRes.json();
    expect(
      quizAllBody.items.map((i: { studentId: string }) => i.studentId),
    ).toEqual([s1.student.id]);
    // Active linked retake satisfies both quiz_in_progress and quiz_alternative without double counting
    expect(quizAllBody.items[0].featureCounts.quiz_completed).toBe(1);
    expect(quizAllBody.items[0].featureCounts.quiz_in_progress).toBe(1);
    expect(quizAllBody.items[0].featureCounts.quiz_alternative).toBe(1);

    // 3. Feature filter: simulation + replay (ALL) → only s1
    const featRes = await GET_STUDENTS(
      req(
        "http://localhost/api/admin/students?feature=simulation,replay&featureMatch=all",
      ),
    );
    expect(
      (await featRes.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.student.id]);

    // 4. Feature filter: quiz_alternative → s1 (active retake) and s2 (single-question coach practice)
    const altRes = await GET_STUDENTS(
      req("http://localhost/api/admin/students?feature=quiz_alternative"),
    );
    expect(
      (await altRes.json()).items
        .map((i: { studentId: string }) => i.studentId)
        .sort(),
    ).toEqual([s1.student.id, s2.student.id].sort());

    // 5. Consent filter: AGREE on active form → only s1 (s3 has superseded AGREE → NONE)
    const agreeRes = await GET_STUDENTS(
      req("http://localhost/api/admin/students?consent=AGREE"),
    );
    expect(
      (await agreeRes.json()).items.map(
        (i: { studentId: string }) => i.studentId,
      ),
    ).toEqual([s1.student.id]);
    const noneRes = await GET_STUDENTS(
      req("http://localhost/api/admin/students?consent=NONE"),
    );
    const noneBody = await noneRes.json();
    const s3Row = noneBody.items.find(
      (i: { studentId: string }) => i.studentId === s3.student.id,
    );
    expect(s3Row.consentSupersededAgree).toBe(true);

    // 6. excludePromptExempt=1: excludes s2 (all classes excluded), keeps s1 (mixed) and s3 (active)
    const exemptRes = await GET_STUDENTS(
      req("http://localhost/api/admin/students?excludePromptExempt=1"),
    );
    expect(
      (await exemptRes.json()).items
        .map((i: { studentId: string }) => i.studentId)
        .sort(),
    ).toEqual([s1.student.id, s3.student.id].sort());

    // 7. Direct identifier lookup (study code & 811 ID)
    const codeLookup = await LOOKUP_STUDENT(
      req("http://localhost/api/admin/students/lookup", {
        method: "POST",
        body: JSON.stringify({ identifier: "s-alice1" }),
      }),
    );
    expect(codeLookup.status).toBe(200);
    expect((await codeLookup.json()).studentId).toBe(s1.student.id);

    const ugaLookup = await LOOKUP_STUDENT(
      req("http://localhost/api/admin/students/lookup", {
        method: "POST",
        body: JSON.stringify({ identifier: "#811-000-111" }),
      }),
    );
    expect(ugaLookup.status).toBe(200);
    expect((await ugaLookup.json()).studentId).toBe(s1.student.id);

    // 8. Post-quiz recording filter finds legacy recording (areas=",quiz,simulation,") via overlapping ExamResult + post-quiz sim,
    // and does NOT match an unrelated recording starting after quiz completion.
    await prisma.sessionRecording.create({
      data: {
        id: "22222222-2222-4333-8444-555555555555",
        studentId: s1.student.id,
        startedAt: new Date(T0 + 90_000),
        lastEventAt: new Date(T0 + 110_000),
        entryPath: "/student/library",
        areas: ",material,",
        userAgent: "ua",
        deviceType: "desktop",
        viewportWidth: 1280,
        viewportHeight: 720,
      },
    });
    const postQuizPage = await listSessionRecordingsPage({
      q: "",
      area: "post_quiz",
      page: 1,
      pageSize: 20,
    });
    expect(postQuizPage.total).toBe(1);
    expect(postQuizPage.recordings.map((r) => r.id)).toEqual([
      "11111111-2222-4333-8444-555555555555",
    ]);
  });

  it("handles keyset pagination with tied timestamps, verified survey invites, researcher visibility, lazy details, and deleted student fallback", async () => {
    const researcher = await createResearcher();
    const { teacher } = await createTeacher();
    const cls = await createClass(teacher.id, "PHYS 1211");
    const quiz = await prisma.quiz.create({
      data: { name: "Optics", teacherId: teacher.id },
    });
    const { user, student } = await createStudent({
      email: "dana@test.edu",
      username: "dana_d",
    });

    // Two events sharing exact timestamp T0 (tied timestamp test)
    await prisma.simulationSession.createMany({
      data: [
        {
          id: "sim-a",
          simulationId: "s1",
          studentId: student.id,
          classId: cls.id,
          quizId: quiz.id,
          surface: "library",
          startedAt: new Date(T0),
          dwellMs: 10_000,
          activeMs: 8_000,
        },
        {
          id: "sim-b",
          simulationId: "s2",
          studentId: student.id,
          classId: cls.id,
          quizId: quiz.id,
          surface: "library",
          startedAt: new Date(T0),
          dwellMs: 12_000,
          activeMs: 9_000,
        },
      ],
    });

    // Survey linked via verified SurveyInvite (userId null on SurveyResponse) + unrelated reused-email response (must NOT appear!)
    const form = await prisma.surveyForm.create({
      data: {
        kind: "POST",
        role: "STUDENT",
        period: 1,
        title: "Post Survey 1",
        questions: JSON.stringify([{ id: "q1", prompt: "How helpful?" }]),
      },
    });
    const verifiedResp = await prisma.surveyResponse.create({
      data: {
        formId: form.id,
        userId: null,
        kind: "POST",
        role: "STUDENT",
        answers: JSON.stringify({ q1: "Very helpful" }),
        source: "LINK",
        nameSnapshot: "Dana Delta",
        emailSnapshot: user.email,
        submittedAt: new Date(T0 + 10_000),
      },
    });
    await prisma.surveyInvite.create({
      data: {
        tokenHash: "tok-verified",
        formId: form.id,
        userId: user.id,
        email: user.email,
        name: "Dana Delta",
        responseId: verifiedResp.id,
      },
    });
    await prisma.surveyResponse.create({
      data: {
        formId: form.id,
        userId: null,
        kind: "POST",
        role: "STUDENT",
        answers: JSON.stringify({ q1: "Unverified reused email" }),
        source: "LINK",
        nameSnapshot: "Someone Else",
        emailSnapshot: user.email,
        submittedAt: new Date(T0 + 20_000),
      },
    });

    // Message & Guardrail event (user confirmed RESEARCHER can see both)
    const msg = await prisma.message.create({
      data: {
        classId: cls.id,
        direction: "STUDENT_TO_TEACHER",
        senderUserId: user.id,
        subject: "Question on lab",
        body: "Can I review problem 3?",
        createdAt: new Date(T0 + 30_000),
      },
    });
    await prisma.guardrailEvent.create({
      data: {
        surface: "assistant_chat",
        userId: user.id,
        blocked: false,
        reasons: JSON.stringify(["off_topic (0.78)"]),
        createdAt: new Date(T0 + 40_000),
      },
    });

    // Retained coach session + ExamResult so we can also test deleted-student archival fallback
    await prisma.examResult.create({
      data: {
        quizAttemptId: "arch-att-1",
        studentId: student.id,
        classId: cls.id,
        quizId: quiz.id,
        studentName: "Dana Delta",
        className: cls.name,
        topicName: "Optics",
        quizName: quiz.name,
        score: 85,
        correctCount: 17,
        totalCount: 20,
        completedAt: new Date(T0 + 50_000),
        reviewSnapshot: "{}",
        summary: "Solid grasp of reflection.",
        summaryStatus: "READY",
      },
    });
    await prisma.wrongAnswerCoachSession.create({
      data: {
        attemptId: "arch-att-1",
        examResultId: "er-ref",
        studentId: student.id,
        studentUserId: user.id,
        classId: cls.id,
        quizId: quiz.id,
        questionId: "q-1",
        questionIndex: 0,
        check3VersionId: "v-c3",
        heldOutVersionId: "v-ho",
        questionSnapshotJson: "{}",
        chosenOptionText: "Option B",
        startedAt: new Date(T0 + 60_000),
      },
    });

    asUser(researcher.id, "RESEARCHER");

    // Page through with limit=2, inserting a newer event mid-pagination to verify cursor stability
    const p1Res = await GET_TIMELINE(
      req(
        `http://localhost/api/admin/students/${student.id}/timeline?limit=2&order=desc`,
      ),
      { params: Promise.resolve({ studentId: student.id }) },
    );
    const p1 = await p1Res.json();
    expect(p1.events).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.categoryCounts.survey).toBe(1); // ONLY verifiedResp, NOT unverified reused-email response!
    expect(p1.categoryCounts.message).toBe(1);
    expect(p1.categoryCounts.guardrail).toBe(1);

    // Intervening newer event inserted between page 1 and page 2
    await prisma.simulationSession.create({
      data: {
        id: "sim-intervening",
        simulationId: "s3",
        studentId: student.id,
        surface: "library",
        startedAt: new Date(T0 + 999_000),
      },
    });

    const collected = [...p1.events];
    let cursor = p1.nextCursor;
    while (cursor) {
      const nextRes = await GET_TIMELINE(
        req(
          `http://localhost/api/admin/students/${student.id}/timeline?limit=2&order=desc&cursor=${encodeURIComponent(cursor)}`,
        ),
        { params: Promise.resolve({ studentId: student.id }) },
      );
      const nextPage = await nextRes.json();
      collected.push(...nextPage.events);
      cursor = nextPage.nextCursor;
    }

    const keys = collected.map((e) => e.eventKey);
    // No duplicates, both tied-timestamp sims present, intervening newer event didn't shift cursor
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain("simulation:sim-a");
    expect(keys).toContain("simulation:sim-b");
    expect(keys).not.toContain("simulation:sim-intervening");

    // Lazy detail endpoints work for survey, message, and quiz_summary
    const surveyDetail = await GET_EVENT_DETAIL(
      req(
        `http://localhost/api/admin/students/${student.id}/events/survey/${verifiedResp.id}`,
      ),
      {
        params: Promise.resolve({
          studentId: student.id,
          source: "survey",
          eventId: verifiedResp.id,
        }),
      },
    );
    expect(surveyDetail.status).toBe(200);
    expect(await surveyDetail.json()).toEqual({
      source: "survey",
      items: [{ prompt: "How helpful?", answer: "Very helpful" }],
    });

    const msgDetail = await GET_EVENT_DETAIL(
      req(
        `http://localhost/api/admin/students/${student.id}/events/message/${msg.id}`,
      ),
      {
        params: Promise.resolve({
          studentId: student.id,
          source: "message",
          eventId: msg.id,
        }),
      },
    );
    expect(msgDetail.status).toBe(200);
    expect((await msgDetail.json()).body).toBe("Can I review problem 3?");

    const summaryDetail = await GET_EVENT_DETAIL(
      req(
        `http://localhost/api/admin/students/${student.id}/events/quiz_summary/arch-att-1`,
      ),
      {
        params: Promise.resolve({
          studentId: student.id,
          source: "quiz_summary",
          eventId: "arch-att-1",
        }),
      },
    );
    expect(summaryDetail.status).toBe(200);
    expect((await summaryDetail.json()).summary).toBe(
      "Solid grasp of reflection.",
    );

    // Delete live account → archival timeline still resolves via retained records + verified studentUserId
    await prisma.user.delete({ where: { id: user.id } });
    const archivedProfile = await getAdminStudentProfile(student.id);
    expect(archivedProfile).not.toBeNull();
    expect(archivedProfile!.profile.isDeletedAccount).toBe(true);
    expect(archivedProfile!.profile.name).toBe("Dana Delta");
    expect(archivedProfile!.profile.userId).toBe(user.id);
  });

  it("handles review regressions: >1000 post-quiz replays without P2029, duplicate linked practice rows, mixed-format consent timestamps, completion-safe cursors, and ambiguous 811 IDs", async () => {
    const admin = await createAdmin();
    const { teacher } = await createTeacher();
    const cls = await createClass(teacher.id, "PHYS 1311");
    const quiz = await prisma.quiz.create({
      data: { name: "Thermodynamics", teacherId: teacher.id },
    });
    const sA = await createStudent({
      email: "alex.one@test.edu",
      username: "alex_one",
    });
    const sB = await createStudent({
      email: "alex.two@test.edu",
      username: "alex_two",
    });
    await prisma.user.updateMany({
      where: { id: { in: [sA.user.id, sB.user.id] } },
      data: { firstName: "Alex", lastName: "Morgan" },
    });
    await prisma.classEnrollment.createMany({
      data: [
        { classId: cls.id, studentId: sA.student.id },
        { classId: cls.id, studentId: sB.student.id },
      ],
    });

    // 1. Scale test: >1,000 matching post_quiz recordings must paginate in SQL without SQLite P2029 parameter overflow.
    const bulkRecordings = Array.from({ length: 1050 }, (_, idx) => ({
      id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
      studentId: sA.student.id,
      startedAt: new Date(T0 + idx * 1000),
      lastEventAt: new Date(T0 + idx * 1000 + 500),
      entryPath: `/student/classes/${cls.id}/quiz/${quiz.id}`,
      areas: ",quiz,post_quiz,",
      userAgent: "ua",
      deviceType: "desktop",
      viewportWidth: 1280,
      viewportHeight: 720,
    }));
    await prisma.sessionRecording.createMany({ data: bulkRecordings });
    const bulkPage = await listSessionRecordingsPage({
      area: "post_quiz",
      q: "alex.one",
      page: 2,
      pageSize: 25,
    });
    expect(bulkPage.total).toBe(1050);
    expect(bulkPage.recordings).toHaveLength(25);

    // 2. Non-unique QuizPracticeAttempt.quizAttemptId: 2 rows pointing to the same QuizAttempt must NOT duplicate directory counts or timeline events.
    const sharedAtt = await prisma.quizAttempt.create({
      data: {
        studentId: sA.student.id,
        classId: cls.id,
        quizId: null,
        practiceVersionId: "pv-multi",
        practiceVersionName: "Alt Multi",
        startedAt: new Date(T0 + 5_000_000),
        completedAt: null,
      },
    });
    await prisma.quizPracticeAttempt.createMany({
      data: [
        {
          studentId: sA.student.id,
          classId: cls.id,
          quizId: quiz.id,
          versionId: "pv-multi",
          versionName: "Alt Multi",
          quizAttemptId: sharedAtt.id,
          questions: "[]",
          startedAt: new Date(T0 + 5_000_000),
        },
        {
          studentId: sA.student.id,
          classId: cls.id,
          quizId: quiz.id,
          versionId: "pv-multi",
          versionName: "Alt Multi",
          quizAttemptId: sharedAtt.id,
          questions: "[]",
          startedAt: new Date(T0 + 5_001_000),
        },
      ],
    });

    // 3. Mixed-format ConsentRecord timestamps: older ISO AGREE + newer legacy integer-ms DECLINE.
    // Directory filter, directory row, and profile must all agree on DECLINE.
    const form = await prisma.consentFormVersion.create({
      data: {
        role: "STUDENT",
        version: "v-mix",
        title: "Mixed Consent",
        bodyHtml: "<p>v</p>",
        isActive: true,
      },
    });
    await prisma.consentRecord.create({
      data: {
        id: "cr-iso-older",
        userId: sA.user.id,
        role: "STUDENT",
        formVersionId: form.id,
        decision: "AGREE",
        ugaId: "811999001",
        signatureTypedName: "Alex Morgan",
        ipAddress: "127.0.0.1",
        userAgent: "ua",
        deviceType: "desktop",
        signerNameSnapshot: "Alex Morgan",
        signerEmailSnapshot: sA.user.email,
        signedAt: new Date(T0),
      },
    });
    // Insert newer legacy integer-ms DECLINE directly via SQLite raw SQL.
    await prisma.$executeRaw`
      INSERT INTO "ConsentRecord" (
        id, userId, role, formVersionId, decision, ugaId,
        signatureTypedName, ipAddress, userAgent, deviceType,
        signerNameSnapshot, signerEmailSnapshot, signedAt
      ) VALUES (
        'cr-int-newer', ${sA.user.id}, 'STUDENT', ${form.id}, 'DECLINE', '811999001',
        'Alex Morgan', '127.0.0.1', 'ua', 'desktop',
        'Alex Morgan', ${sA.user.email}, ${T0 + 60_000}
      )
    `;

    // 4. Roster row with email belonging to sA must NOT leak 811 ID onto same-name sB,
    // and conflicting 811 ID shared across two students must return 409 from lookup.
    await prisma.classStudentList.create({
      data: {
        classId: cls.id,
        orgDefinedId: "811999001",
        firstName: "Alex",
        lastName: "Morgan",
        email: sA.user.email,
      },
    });
    await prisma.consentRecord.create({
      data: {
        userId: sB.user.id,
        role: "STUDENT",
        formVersionId: form.id,
        decision: "AGREE",
        ugaId: "811999001",
        signatureTypedName: "Alex Morgan",
        ipAddress: "127.0.0.1",
        userAgent: "ua",
        deviceType: "desktop",
        signerNameSnapshot: "Alex Morgan",
        signerEmailSnapshot: sB.user.email,
        signedAt: new Date(T0 + 120_000),
      },
    });

    asUser(admin.id, "ADMIN");

    const dirRes = await GET_STUDENTS(
      req(
        `http://localhost/api/admin/students?consent=DECLINE&quizId=${quiz.id}`,
      ),
    );
    expect(dirRes.status).toBe(200);
    const dirBody = await dirRes.json();
    expect(dirBody.items).toHaveLength(1);
    expect(dirBody.items[0].studentId).toBe(sA.student.id);
    expect(dirBody.items[0].consentStatus).toBe("DECLINE");
    expect(dirBody.items[0].featureCounts.quiz_in_progress).toBe(1);
    expect(dirBody.items[0].featureCounts.quiz_alternative).toBe(1);

    const profileA = await getAdminStudentProfile(sA.student.id);
    expect(profileA?.profile.consent.status).toBe("DECLINE");

    // sB must NOT inherit sA's roster row via name fallback (it only has its own consent ugaId).
    const conflictLookup = await LOOKUP_STUDENT(
      req("http://localhost/api/admin/students/lookup", {
        method: "POST",
        body: JSON.stringify({ identifier: "811999001" }),
      }),
    );
    expect(conflictLookup.status).toBe(409);

    // 5. Completion-safe cursor stability in both ASC and DESC: completing sharedAtt mid-pagination
    // must never duplicate or drop sharedAtt across pages.
    await prisma.simulationSession.createMany({
      data: [
        {
          id: "sim-before",
          simulationId: "s1",
          studentId: sA.student.id,
          surface: "library",
          startedAt: new Date(T0 + 4_999_000),
        },
        {
          id: "sim-after",
          simulationId: "s2",
          studentId: sA.student.id,
          surface: "library",
          startedAt: new Date(T0 + 5_005_000),
        },
      ],
    });

    const ascP1 = await (
      await GET_TIMELINE(
        req(
          `http://localhost/api/admin/students/${sA.student.id}/timeline?category=quiz_in_progress,quiz_alternative,simulation&order=asc&limit=2`,
        ),
        { params: Promise.resolve({ studentId: sA.student.id }) },
      )
    ).json();
    expect(ascP1.events.map((e: { eventKey: string }) => e.eventKey)).toEqual([
      "simulation:sim-before",
      `quiz_run:${sharedAtt.id}`,
    ]);
    expect(ascP1.categoryCounts.quiz_in_progress).toBe(1);

    // Student submits sharedAtt between page 1 and page 2!
    await prisma.quizAttempt.update({
      where: { id: sharedAtt.id },
      data: { completedAt: new Date(T0 + 5_010_000), score: 80 },
    });

    const ascP2 = await (
      await GET_TIMELINE(
        req(
          `http://localhost/api/admin/students/${sA.student.id}/timeline?category=quiz_in_progress,quiz_alternative,simulation&order=asc&limit=2&cursor=${encodeURIComponent(ascP1.nextCursor)}`,
        ),
        { params: Promise.resolve({ studentId: sA.student.id }) },
      )
    ).json();
    // Must not re-emit sharedAtt even though completedAt > sim-after.startedAt!
    expect(ascP2.events.map((e: { eventKey: string }) => e.eventKey)).toEqual([
      "simulation:sim-after",
    ]);
  });
});
