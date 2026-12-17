import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/email", async (orig) => ({
  ...(await orig<typeof import("@/lib/email")>()),
  sendEmailToRecipient: vi.fn().mockResolvedValue(undefined),
  getSenderOverride: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/queue", async (orig) => ({
  ...(await orig<typeof import("@/lib/queue")>()),
  enqueueResearchEmails: vi.fn(),
  enqueueSurveyCompensationEmails: vi.fn(),
  enqueueSurveyExtraction: vi.fn(),
  enqueueConsentEmails: vi.fn(),
}));

import { GET as dueGet, POST as duePost } from "@/app/api/surveys/due/route";
import {
  GET as inviteGet,
  POST as invitePost,
} from "@/app/api/surveys/invite/[token]/route";
import { GET as consentGet } from "@/app/api/consent/route";
import { POST as repromptDismiss } from "@/app/api/consent/reprompt/dismiss/route";
import {
  GET as surveyDetailGet,
  PATCH as surveyPatch,
} from "@/app/api/admin/surveys/[id]/route";
import { GET as surveysGet } from "@/app/api/admin/surveys/route";
import { GET as surveyQuizzesGet } from "@/app/api/admin/surveys/quizzes/route";
import { GET as compensationExportGet } from "@/app/api/admin/surveys/compensation-export/route";
import { POST as backfillCompEmailsPost } from "@/app/api/admin/surveys/[id]/compensation-emails/backfill/route";
import { POST as campaignPost } from "@/app/api/admin/research-email/campaigns/route";
import {
  materializeDueCampaigns,
  previewRecipients,
} from "@/lib/research-email-server";
import { deliverSurveyCompensationEmail } from "@/lib/survey-compensation-email";
import { enqueueSurveyCompensationEmails } from "@/lib/queue";
import { sendEmailToRecipient } from "@/lib/email";
import { newSurveyToken } from "@/lib/survey-server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findSurveyTemplate } from "@/lib/survey-templates";
import { resetDb, createStudent, createAdmin, createTeacher } from "./db";

const mockAuth = vi.mocked(auth);

function asUser(user: { id: string; role: string; email: string }) {
  mockAuth.mockResolvedValue({
    user: { ...user, firstName: "Stu", lastName: "Student" },
  } as never);
}

function jsonReq(url: string, body: unknown, method = "POST") {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function consentForm() {
  return prisma.consentFormVersion.create({
    data: {
      role: "STUDENT",
      version: "v1",
      title: "Student consent",
      bodyHtml: "<p>x</p>",
      isActive: true,
    },
  });
}

async function decide(
  userId: string,
  formVersionId: string,
  decision: "AGREE" | "DECLINE",
  signedAt = new Date(),
) {
  await prisma.consentRecord.create({
    data: {
      userId,
      role: "STUDENT",
      formVersionId,
      decision,
      interviewRecordingChoice: decision === "AGREE" ? "AUDIO_ONLY" : null,
      signatureTypedName: "Stu Student",
      ipAddress: "127.0.0.1",
      userAgent: "test",
      deviceType: "desktop",
      signerNameSnapshot: "Stu Student",
      signerEmailSnapshot: "stu@example.com",
      signedAt,
    },
  });
}

async function form(kind: "PRE" | "POST", period = 1, isEnabled = true) {
  const template = findSurveyTemplate(
    kind === "PRE" ? "student-pre" : "student-post",
  )!;
  return prisma.surveyForm.create({
    data: {
      kind,
      role: "STUDENT",
      period,
      title: `${kind} ${period}`,
      questions: JSON.stringify(template.questions),
      isEnabled,
    },
  });
}

function answersFor(questions: string) {
  const answers: Record<string, string | string[]> = {};
  for (const q of JSON.parse(questions)) {
    if (q.type === "section" || !q.required) continue;
    answers[q.id] =
      q.type === "multi" ? [q.options[0]] : (q.options[0] ?? "Some answer");
  }
  return answers;
}

async function respond(
  userId: string,
  f: { id: string; kind: string },
  submittedAt = new Date(),
) {
  await prisma.surveyResponse.create({
    data: {
      formId: f.id,
      userId,
      kind: f.kind,
      role: "STUDENT",
      answers: "{}",
      nameSnapshot: "Stu Student",
      emailSnapshot: "stu@example.com",
      submittedAt,
    },
  });
}

async function patch(id: string, body: unknown) {
  return surveyPatch(jsonReq(`/api/admin/surveys/${id}`, body, "PATCH"), {
    params: Promise.resolve({ id }),
  });
}

const past = new Date(Date.now() - 30 * 86_400_000);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
/** Lets the clock move on, so "before"/"after" timestamps never tie. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

async function enabledPerSlot() {
  const enabled = await prisma.surveyForm.findMany({
    where: { isEnabled: true },
    select: { kind: true, role: true, period: true },
  });
  const counts = new Map<string, number>();
  for (const f of enabled) {
    const key = `${f.kind}-${f.role}-${f.period}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Math.max(0, ...counts.values());
}

beforeEach(async () => {
  await resetDb();
  mockAuth.mockReset();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("post-survey periods", () => {
  it("keeps one enabled post-survey per period", async () => {
    const admin = await createAdmin();
    const p1 = await form("POST", 1);
    const p2 = await form("POST", 2);
    const p1b = await form("POST", 1, false);
    asUser(admin);

    expect((await patch(p1b.id, { isEnabled: true })).status).toBe(200);
    const enabled = await prisma.surveyForm.findMany({
      where: { isEnabled: true },
      select: { id: true },
    });
    expect(enabled.map((f) => f.id).sort()).toEqual([p1b.id, p2.id].sort());

    // Moving an enabled form into period 2 takes that slot over.
    expect((await patch(p1b.id, { period: 2 })).status).toBe(200);
    expect(
      (await prisma.surveyForm.findUniqueOrThrow({ where: { id: p2.id } }))
        .isEnabled,
    ).toBe(false);
    expect(p1.id).toBeTruthy();

    // PRE forms have no period.
    const pre = await form("PRE");
    expect((await patch(pre.id, { period: 2 })).status).toBe(400);
  });

  it("only prompts an enabled post-survey and keeps the first start time", async () => {
    const admin = await createAdmin();
    const pre = await form("PRE");
    const off = await form("POST", 1, false);
    asUser(admin);
    expect((await patch(pre.id, { promptInApp: true })).status).toBe(400);
    expect((await patch(off.id, { promptInApp: true })).status).toBe(400);

    const p1 = await form("POST", 1);
    expect((await patch(p1.id, { promptInApp: true })).status).toBe(200);
    const started = (
      await prisma.surveyForm.findUniqueOrThrow({ where: { id: p1.id } })
    ).promptStartedAt;
    expect(started).toBeInstanceOf(Date);

    await patch(p1.id, { promptInApp: false });
    await patch(p1.id, { promptInApp: true });
    const again = await prisma.surveyForm.findUniqueOrThrow({
      where: { id: p1.id },
    });
    expect(again.promptInApp).toBe(true);
    expect(again.promptStartedAt?.getTime()).toBe(started?.getTime());

    // Disabling stops the prompt.
    await patch(p1.id, { isEnabled: false });
    expect(
      (await prisma.surveyForm.findUniqueOrThrow({ where: { id: p1.id } }))
        .promptInApp,
    ).toBe(false);
  });
});

describe("in-app post-survey", () => {
  it("is mandatory for prior participants, checks the form, and counts link responses", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const p2 = await form("POST", 2);
    const { user: veteran } = await createStudent();
    const { user: linked } = await createStudent();
    const { user: newcomer } = await createStudent();
    for (const u of [veteran, linked]) {
      await decide(u.id, consent.id, "AGREE", past);
      await respond(u.id, pre, past);
    }
    await respond(linked.id, p1, past); // answered via an emailed link

    asUser(admin);
    await patch(p1.id, { promptInApp: true });
    // Joins after the prompt started.
    await decide(newcomer.id, consent.id, "AGREE");
    await respond(newcomer.id, pre);

    asUser(veteran);
    const due = await (await dueGet()).json();
    expect(due).toMatchObject({
      state: "DUE",
      kind: "POST",
      period: 1,
      mandatory: true,
    });
    expect(due.form.id).toBe(p1.id);

    const wrong = await duePost(
      jsonReq("/api/surveys/due", {
        formId: p2.id,
        answers: answersFor(p2.questions),
      }),
    );
    expect(wrong.status).toBe(409);
    const ok = await duePost(
      jsonReq("/api/surveys/due", {
        formId: p1.id,
        answers: answersFor(p1.questions),
      }),
    );
    expect(ok.status).toBe(200);
    expect(
      await prisma.surveyResponse.findFirstOrThrow({
        where: { userId: veteran.id, formId: p1.id },
      }),
    ).toMatchObject({ kind: "POST", source: "APP", irbAgreed: true });
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
    // A retried submission is a no-op success.
    const retry = await duePost(
      jsonReq("/api/surveys/due", {
        formId: p1.id,
        answers: answersFor(p1.questions),
      }),
    );
    expect(retry.status).toBe(200);

    asUser(linked);
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
    asUser(newcomer);
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });

    asUser(admin);
    const list = await (await surveysGet()).json();
    const row = list.forms.find((f: { id: string }) => f.id === p1.id);
    expect(row).toMatchObject({
      period: 1,
      promptInApp: true,
      promptAudience: { eligible: 2, completed: 2 },
    });
  });
});

describe("IRB re-consent prompt", () => {
  it("asks a decliner once per campaign and never hands them the old post-survey", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const { user } = await createStudent();
    await decide(user.id, consent.id, "DECLINE", past);
    await respond(user.id, pre, past); // took the optional pre-survey

    asUser(user);
    expect((await (await consentGet()).json()).reprompt).toBeNull();

    asUser(admin);
    await patch(p1.id, { promptInApp: true });

    asUser(user);
    const status = await (await consentGet()).json();
    expect(status).toMatchObject({
      needsDecision: false,
      reprompt: { campaignKey: p1.id, period: 1 },
    });
    // Surveys hold back while the consent prompt is pending.
    expect(await (await dueGet()).json()).toEqual({
      state: "CONSENT_PENDING",
    });

    expect((await repromptDismiss()).status).toBe(200);
    expect((await (await consentGet()).json()).reprompt).toBeNull();
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });

    // A later period asks again.
    await tick();
    const p2 = await form("POST", 2);
    asUser(admin);
    await patch(p2.id, { promptInApp: true });
    asUser(user);
    expect((await (await consentGet()).json()).reprompt).toMatchObject({
      campaignKey: p2.id,
      period: 2,
    });

    // Re-consenting: the newest decision wins everywhere. Their optional
    // pre-survey predates the prompts but their AGREE doesn't, so they joined
    // the study now and owe neither earlier post-survey.
    await decide(user.id, consent.id, "AGREE");
    expect((await (await consentGet()).json()).reprompt).toBeNull();
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });

    // A decliner who never took the pre-survey gets it (mandatory) after
    // re-consenting, and then nothing more.
    const { user: fresh } = await createStudent();
    await decide(fresh.id, consent.id, "DECLINE", past);
    await decide(fresh.id, consent.id, "AGREE");
    asUser(fresh);
    const preDue = await (await dueGet()).json();
    expect(preDue).toMatchObject({
      state: "DUE",
      kind: "PRE",
      mandatory: true,
    });
    await duePost(
      jsonReq("/api/surveys/due", {
        formId: pre.id,
        answers: answersFor(pre.questions),
      }),
    );
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
  });
});

describe("study period lock", () => {
  it("refuses to move a form with responses, links or a started prompt", async () => {
    const admin = await createAdmin();
    const { user } = await createStudent();
    const answered = await form("POST", 1);
    await respond(user.id, answered);
    const linked = await form("POST", 1, false);
    await prisma.surveyInvite.create({
      data: {
        tokenHash: "hash-1",
        formId: linked.id,
        email: "a@uga.edu",
        name: "A",
      },
    });
    const prompted = await form("POST", 1, false);
    await prisma.surveyForm.update({
      where: { id: prompted.id },
      data: { promptStartedAt: past },
    });
    const fresh = await form("POST", 1, false);
    asUser(admin);

    for (const f of [answered, linked, prompted]) {
      const res = await patch(f.id, { period: 2 });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/Create a new survey/);
      expect(
        (await prisma.surveyForm.findUniqueOrThrow({ where: { id: f.id } }))
          .period,
      ).toBe(1);
    }
    // Re-sending the current period is not a change.
    expect((await patch(answered.id, { period: 1 })).status).toBe(200);
    expect((await patch(fresh.id, { period: 2 })).status).toBe(200);
  });
});

describe("slot invariant under concurrent edits", () => {
  it.each([false, true])(
    "enabling A in P1 while a parallel request moves A to P2 (reversed: %s)",
    async (reversed) => {
      const admin = await createAdmin();
      const a = await form("POST", 1, false);
      await form("POST", 2); // B holds the Period 2 slot
      asUser(admin);
      const requests = [
        () => patch(a.id, { isEnabled: true }),
        () => patch(a.id, { period: 2 }),
      ];
      if (reversed) requests.reverse();
      const results = await Promise.all(requests.map((r) => r()));
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(await enabledPerSlot()).toBe(1);
      expect(
        await prisma.surveyForm.findUniqueOrThrow({ where: { id: a.id } }),
      ).toMatchObject({ period: 2, isEnabled: true });
    },
  );
});

describe("post-survey eligibility across consent history", () => {
  it("uses the standing decision when the prompt started", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const { user } = await createStudent();
    // AGREE → PRE → DECLINE (before the cutoff) → AGREE (after).
    await decide(user.id, consent.id, "AGREE", daysAgo(30));
    await respond(user.id, pre, daysAgo(29));
    await decide(user.id, consent.id, "DECLINE", daysAgo(10));
    asUser(admin);
    await patch(p1.id, { promptInApp: true });
    await tick();
    await decide(user.id, consent.id, "AGREE");

    asUser(user);
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
    asUser(admin);
    const row = (await (await surveysGet()).json()).forms.find(
      (f: { id: string }) => f.id === p1.id,
    );
    expect(row.promptAudience).toEqual({ eligible: 0, completed: 0 });
  });

  it("carries a period 1 AGREE across a consent version published later", async () => {
    const admin = await createAdmin();
    const v1 = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const { user } = await createStudent();
    await decide(user.id, v1.id, "AGREE", daysAgo(30));
    await respond(user.id, pre, daysAgo(29));
    asUser(admin);
    await patch(p1.id, { promptInApp: true });

    // v2 replaces v1; until they decide on it, consent comes first.
    await prisma.consentFormVersion.update({
      where: { id: v1.id },
      data: { isActive: false },
    });
    const v2 = await prisma.consentFormVersion.create({
      data: {
        role: "STUDENT",
        version: "v2",
        title: "Student consent v2",
        bodyHtml: "<p>y</p>",
        isActive: true,
      },
    });
    asUser(user);
    expect(await (await dueGet()).json()).toEqual({ state: "CONSENT_PENDING" });
    await tick();
    await decide(user.id, v2.id, "AGREE");
    expect(await (await dueGet()).json()).toMatchObject({
      state: "DUE",
      kind: "POST",
      period: 1,
    });
  });
});

describe("re-consent prompt timing", () => {
  it("ends when the student declines again after the campaign started", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const { user } = await createStudent();
    await decide(user.id, consent.id, "DECLINE", past);
    await respond(user.id, pre, past);
    asUser(admin);
    await patch(p1.id, { promptInApp: true });

    asUser(user);
    expect((await (await consentGet()).json()).reprompt).not.toBeNull();
    await tick();
    await decide(user.id, consent.id, "DECLINE"); // answered via the form
    expect((await (await consentGet()).json()).reprompt).toBeNull();
    // The survey gate isn't left waiting on consent.
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
  });

  it("doesn't bring period 1 back when period 2's prompt is turned off", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const p1 = await form("POST", 1);
    const p2 = await form("POST", 2);
    const { user } = await createStudent();
    await decide(user.id, consent.id, "DECLINE", past);
    asUser(admin);
    await patch(p1.id, { promptInApp: true });
    await tick();
    await patch(p2.id, { promptInApp: true });
    await tick();

    asUser(user);
    expect((await (await consentGet()).json()).reprompt).toMatchObject({
      campaignKey: p2.id,
    });
    expect((await repromptDismiss()).status).toBe(200);

    asUser(admin);
    await patch(p2.id, { promptInApp: false });
    asUser(user);
    expect((await (await consentGet()).json()).reprompt).toBeNull();
  });
});

describe("post-survey email by period", () => {
  it("points links at the chosen period's form, defaulting to the lowest", async () => {
    const admin = await createAdmin();
    await createStudent();
    const p1 = await form("POST", 1);
    const p2 = await form("POST", 2);
    asUser(admin);

    const send = (audience: Record<string, unknown>) =>
      campaignPost(
        jsonReq("/api/admin/research-email/campaigns", {
          kind: "POST_SURVEY",
          replyTo: "",
          versions: { STUDENT: { subject: "Hi", body: "{{surveyLink}}" } },
          attachments: [],
          audience: { roles: ["STUDENT"], target: "ALL", ...audience },
        }),
      );

    expect((await send({ period: 2 })).status).toBe(201);
    await materializeDueCampaigns();
    expect((await prisma.surveyInvite.findFirstOrThrow()).formId).toBe(p2.id);

    await prisma.surveyInvite.deleteMany();
    expect((await send({})).status).toBe(201);
    await materializeDueCampaigns();
    expect((await prisma.surveyInvite.findFirstOrThrow()).formId).toBe(p1.id);
  });
});

describe("period 3, required quizzes, and interview compensation offer", () => {
  const OFFER_URL = "https://forms.cloud.microsoft/r/Z6qXaeVxR5";

  async function createClassAndQuizzes() {
    const { teacher } = await createTeacher();
    const cls = await prisma.class.create({
      data: { name: "PHYS 1111", teacherId: teacher.id },
    });
    const q1 = await prisma.quiz.create({
      data: { name: "Final exam review 1", teacherId: teacher.id },
    });
    const q2 = await prisma.quiz.create({
      data: { name: "Final exam review 2", teacherId: teacher.id },
    });
    const qOther = await prisma.quiz.create({
      data: { name: "Midterm review", teacherId: teacher.id },
    });
    await prisma.classQuiz.createMany({
      data: [
        { classId: cls.id, quizId: q1.id },
        { classId: cls.id, quizId: q2.id },
      ],
    });
    return { cls, q1, q2, qOther };
  }

  it("gates period 3 in-app prompts, counts, and emails by completed quizzes (using Student.id != User.id) and alternative retakes", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p3 = await form("POST", 3);
    const { cls, q1, q2, qOther } = await createClassAndQuizzes();

    // Ensure Student.id !== User.id for every student.
    const sCompleted = await createStudent({ email: "done@example.com" });
    const sRetake = await createStudent({ email: "retake@example.com" });
    const sIncomplete = await createStudent({ email: "wip@example.com" });
    const sOtherQuiz = await createStudent({ email: "other@example.com" });
    expect(sCompleted.student.id).not.toBe(sCompleted.user.id);

    for (const s of [sCompleted, sRetake, sIncomplete, sOtherQuiz]) {
      await decide(s.user.id, consent.id, "AGREE", past);
      await respond(s.user.id, pre, past);
    }

    // sCompleted finishes q1 (normal attempt)
    await prisma.quizAttempt.create({
      data: {
        studentId: sCompleted.student.id,
        classId: cls.id,
        quizId: q1.id,
        completedAt: new Date(),
      },
    });
    // sRetake finishes q2 via an alternative-version retake (practiceVersionId != null)
    await prisma.quizAttempt.create({
      data: {
        studentId: sRetake.student.id,
        classId: cls.id,
        quizId: q2.id,
        practiceVersionId: "pv_test",
        practiceVersionName: "Alt A",
        completedAt: new Date(),
      },
    });
    // sIncomplete only has an uncompleted attempt on q1
    await prisma.quizAttempt.create({
      data: {
        studentId: sIncomplete.student.id,
        classId: cls.id,
        quizId: q1.id,
        completedAt: null,
      },
    });
    // sOtherQuiz completed an unrelated quiz
    await prisma.quizAttempt.create({
      data: {
        studentId: sOtherQuiz.student.id,
        classId: cls.id,
        quizId: qOther.id,
        completedAt: new Date(),
      },
    });

    asUser(admin);
    // Rejects unknown quiz IDs
    const badQuiz = await patch(p3.id, { requiredQuizIds: ["nonexistent"] });
    expect(badQuiz.status).toBe(400);

    // Rejects requiredQuizIds on PRE forms
    const badPreQuiz = await patch(pre.id, { requiredQuizIds: [q1.id] });
    expect(badPreQuiz.status).toBe(400);

    // Rejects interview link on PRE forms
    const badPreOffer = await patch(pre.id, { interviewSignupUrl: OFFER_URL });
    expect(badPreOffer.status).toBe(400);

    // Valid configuration on Period 3 student post-survey
    const okPatch = await patch(p3.id, {
      requiredQuizIds: [q1.id, q2.id],
      interviewSignupUrl: OFFER_URL,
      interviewCompensationDollars: "15",
      promptInApp: true,
    });
    expect(okPatch.status).toBe(200);

    // Admin detail GET returns parsed array and cents
    const detailRes = await surveyDetailGet(
      new NextRequest(`http://localhost/api/admin/surveys/${p3.id}`),
      { params: Promise.resolve({ id: p3.id }) },
    );
    expect(await detailRes.json()).toMatchObject({
      period: 3,
      requiredQuizIds: [q1.id, q2.id],
      interviewSignupUrl: OFFER_URL,
      interviewCompensationCents: 1500,
    });

    // Admin quizzes picker returns counts
    const quizListRes = await surveyQuizzesGet(
      new NextRequest(
        `http://localhost/api/admin/surveys/quizzes?q=Final&ids=${q1.id}`,
      ),
    );
    const quizList = await quizListRes.json();
    expect(quizList.quizzes).toHaveLength(2);
    const q1Item = quizList.quizzes.find((x: { id: string }) => x.id === q1.id);
    expect(q1Item.completedAttemptCount).toBe(1);
    expect(q1Item.classNames).toEqual(["PHYS 1111"]);

    // Admin prompt audience matches exactly the 2 eligible students
    const listRow = (await (await surveysGet()).json()).forms.find(
      (f: { id: string }) => f.id === p3.id,
    );
    expect(listRow.requiredQuizIds).toEqual([q1.id, q2.id]);
    expect(listRow.interviewCompensationCents).toBe(1500);
    expect(listRow.promptAudience).toEqual({ eligible: 2, completed: 0 });

    // sCompleted sees Period 3 due with interviewOfferPreview (no raw URL pre-submit)
    asUser(sCompleted.user);
    const due1 = await (await dueGet()).json();
    expect(due1).toMatchObject({
      state: "DUE",
      kind: "POST",
      period: 3,
      form: {
        id: p3.id,
        interviewOfferPreview: { compensationCents: 1500 },
      },
    });
    expect(due1.form.interviewSignupUrl).toBeUndefined();

    // Submitting returns the interviewOffer with URL and $15 and queues compensation email
    vi.mocked(enqueueSurveyCompensationEmails).mockClear();
    const submitRes = await duePost(
      jsonReq("/api/surveys/due", {
        formId: p3.id,
        answers: answersFor(p3.questions),
      }),
    );
    expect(submitRes.status).toBe(200);
    expect(await submitRes.json()).toEqual({
      ok: true,
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
      compensationEmailQueued: true,
    });
    expect(enqueueSurveyCompensationEmails).toHaveBeenCalledTimes(1);

    // Duplicate/retried submit still returns interviewOffer, does NOT queue a second email
    const dupRes = await duePost(
      jsonReq("/api/surveys/due", {
        formId: p3.id,
        answers: answersFor(p3.questions),
      }),
    );
    expect(await dupRes.json()).toEqual({
      ok: true,
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
      compensationEmailQueued: false,
    });
    expect(enqueueSurveyCompensationEmails).toHaveBeenCalledTimes(1);
    expect(await prisma.surveyCompensationEmailDelivery.count()).toBe(1);

    // sRetake is also eligible
    asUser(sRetake.user);
    expect((await (await dueGet()).json()).state).toBe("DUE");

    // sIncomplete and sOtherQuiz are NOT eligible
    asUser(sIncomplete.user);
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });
    asUser(sOtherQuiz.user);
    expect(await (await dueGet()).json()).toEqual({ state: "NONE" });

    // Email recipient planning honors form.requiredQuizIds (and skips sCompleted who already answered)
    const emailPlan = await previewRecipients(
      "POST_SURVEY",
      JSON.stringify({ roles: ["STUDENT"], target: "ALL", period: 3 }),
    );
    expect(emailPlan.recipients.map((r) => r.email)).toEqual([
      "retake@example.com",
    ]);
    expect(emailPlan.recipients[0].vars.interviewNotice).toContain(
      "$15 compensation",
    );
    expect(emailPlan.forms?.[0]).toMatchObject({
      period: 3,
      requiredQuizIds: [q1.id, q2.id],
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
    });

    // Campaign-level quizIds narrows further (AND semantics)
    const narrowedPlan = await previewRecipients(
      "POST_SURVEY",
      JSON.stringify({
        roles: ["STUDENT"],
        target: "ALL",
        period: 3,
        quizIds: [q1.id],
      }),
    );
    expect(narrowedPlan.recipients).toEqual([]);
  });

  it("handles public invite link interview offer before, after submission, and after form is disabled", async () => {
    const admin = await createAdmin();
    const p3 = await form("POST", 3);
    asUser(admin);
    await patch(p3.id, {
      interviewSignupUrl: OFFER_URL,
      interviewCompensationDollars: "15",
    });

    const { token, tokenHash } = newSurveyToken();
    await prisma.surveyInvite.create({
      data: {
        tokenHash,
        formId: p3.id,
        email: "invitee@example.com",
        name: "Alex Student",
      },
    });

    // Pre-submit GET exposes interviewOfferPreview, not URL
    const preGet = await (
      await inviteGet(
        new NextRequest(`http://localhost/api/surveys/invite/${token}`),
        {
          params: Promise.resolve({ token }),
        },
      )
    ).json();
    expect(preGet).toMatchObject({
      submitted: false,
      interviewOffer: null,
      form: {
        id: p3.id,
        interviewOfferPreview: { compensationCents: 1500 },
      },
    });

    // Submit returns full interviewOffer and queues exactly one completion email
    const postRes = await invitePost(
      jsonReq(`/api/surveys/invite/${token}`, {
        answers: answersFor(p3.questions),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({
      ok: true,
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
      compensationEmailQueued: true,
    });

    // Second submit on the same accountless token does not duplicate response or email
    const secondPost = await invitePost(
      jsonReq(`/api/surveys/invite/${token}`, {
        answers: answersFor(p3.questions),
      }),
      { params: Promise.resolve({ token }) },
    );
    expect(await secondPost.json()).toEqual({
      ok: true,
      alreadySubmitted: true,
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
      compensationEmailQueued: false,
    });
    expect(
      await prisma.surveyResponse.count({ where: { formId: p3.id } }),
    ).toBe(1);
    expect(
      await prisma.surveyCompensationEmailDelivery.count({
        where: { formId: p3.id },
      }),
    ).toBe(1);

    // Worker delivers the compensation email with the link and $15
    const delivery =
      await prisma.surveyCompensationEmailDelivery.findFirstOrThrow({
        where: { formId: p3.id },
      });
    vi.mocked(sendEmailToRecipient).mockClear();
    expect(await deliverSurveyCompensationEmail(delivery.id)).toEqual({
      status: "SENT",
    });
    expect(sendEmailToRecipient).toHaveBeenCalledTimes(1);
    const sentMail = vi.mocked(sendEmailToRecipient).mock.calls[0][0];
    expect(sentMail.to).toBe("invitee@example.com");
    expect(sentMail.subject).toContain("$15");
    expect(sentMail.text).toContain(OFFER_URL);
    expect(sentMail.text).not.toMatch(/interview/i);

    // Even if form is later disabled, reloading the already-submitted invite still shows Thank You + offer
    await patch(p3.id, { isEnabled: false });
    const afterCloseGet = await inviteGet(
      new NextRequest(`http://localhost/api/surveys/invite/${token}`),
      { params: Promise.resolve({ token }) },
    );
    expect(afterCloseGet.status).toBe(200);
    expect(await afterCloseGet.json()).toMatchObject({
      submitted: true,
      form: null,
      interviewOffer: { url: OFFER_URL, compensationCents: 1500 },
      compensationEmailSent: true,
    });
  });

  it("clears compensation when interview link is removed and omits compensation mention when unset", async () => {
    const admin = await createAdmin();
    const p3 = await form("POST", 3);
    await createStudent({ email: "stu@example.com" });
    asUser(admin);

    // Link set, no dollar amount -> email notice mentions compensation form without a dollar amount
    await patch(p3.id, {
      interviewSignupUrl: OFFER_URL,
      interviewCompensationDollars: "",
    });
    const noCompPlan = await previewRecipients(
      "POST_SURVEY",
      JSON.stringify({ roles: ["STUDENT"], target: "ALL", period: 3 }),
    );
    expect(noCompPlan.recipients[0].vars.compensationNotice).toContain(
      "compensation form",
    );
    expect(noCompPlan.recipients[0].vars.compensationNotice).not.toMatch(
      /interview|\$/i,
    );

    // Teacher POST form rejects setting a compensation form link
    const teacherPost = await prisma.surveyForm.create({
      data: {
        kind: "POST",
        role: "TEACHER",
        period: 3,
        title: "Teacher Post 3",
        questions: "[]",
        isEnabled: false,
      },
    });
    const badTeacher = await patch(teacherPost.id, {
      interviewSignupUrl: OFFER_URL,
    });
    expect(badTeacher.status).toBe(400);

    // Partial PATCH updating only compensation keeps existing URL
    await patch(p3.id, { interviewCompensationDollars: "25" });
    const updatedComp = await prisma.surveyForm.findUniqueOrThrow({
      where: { id: p3.id },
    });
    expect(updatedComp.interviewSignupUrl).toBe(OFFER_URL);
    expect(updatedComp.interviewCompensationCents).toBe(2500);

    // Clearing link clears compensation and empties email notice
    await patch(p3.id, {
      interviewSignupUrl: "",
      interviewCompensationDollars: "15",
    });
    const cleared = await prisma.surveyForm.findUniqueOrThrow({
      where: { id: p3.id },
    });
    expect(cleared.interviewSignupUrl).toBeNull();
    expect(cleared.interviewCompensationCents).toBeNull();
    const noLinkPlan = await previewRecipients(
      "POST_SURVEY",
      JSON.stringify({ roles: ["STUDENT"], target: "ALL", period: 3 }),
    );
    expect(noLinkPlan.recipients[0].vars.interviewNotice).toBe("");
  });

  it("surfaces deleted required quizzes in admin list and email preview warnings", async () => {
    const admin = await createAdmin();
    const p3 = await form("POST", 3);
    const { q1 } = await createClassAndQuizzes();
    await createStudent({ email: "stu2@example.com" });
    asUser(admin);

    expect((await patch(p3.id, { requiredQuizIds: [q1.id] })).status).toBe(200);
    await prisma.quiz.delete({ where: { id: q1.id } });

    const listRow = (await (await surveysGet()).json()).forms.find(
      (f: { id: string }) => f.id === p3.id,
    );
    expect(listRow.missingRequiredQuizCount).toBe(1);

    const plan = await previewRecipients(
      "POST_SURVEY",
      JSON.stringify({ roles: ["STUDENT"], target: "ALL", period: 3 }),
    );
    expect(plan.recipients).toEqual([]);
    expect(plan.skipped.join(" ")).toContain("no longer exists");
  });

  it("exports student post-survey compensation verification CSV and supports idempotent email backfill", async () => {
    const admin = await createAdmin();
    const consent = await consentForm();
    const pre = await form("PRE");
    const p1 = await form("POST", 1);
    const p3 = await form("POST", 3);
    const teacherPost = await prisma.surveyForm.create({
      data: {
        kind: "POST",
        role: "TEACHER",
        period: 3,
        title: "Teacher Post",
        questions: "[]",
      },
    });
    const { cls, q1 } = await createClassAndQuizzes();
    const s1 = await createStudent({ email: "eligible@uga.edu" });
    await prisma.classEnrollment.create({
      data: { classId: cls.id, studentId: s1.student.id },
    });
    await prisma.consentRecord.create({
      data: {
        userId: s1.user.id,
        role: "STUDENT",
        formVersionId: consent.id,
        decision: "AGREE",
        ugaId: "811000123",
        signatureTypedName: "Stu Student",
        ipAddress: "127.0.0.1",
        userAgent: "test",
        deviceType: "desktop",
        signerNameSnapshot: "Stu Student",
        signerEmailSnapshot: "eligible@uga.edu",
      },
    });
    await prisma.quizAttempt.create({
      data: {
        studentId: s1.student.id,
        classId: cls.id,
        quizId: q1.id,
        completedAt: new Date(),
      },
    });

    asUser(admin);
    await patch(p3.id, {
      requiredQuizIds: [q1.id],
      interviewSignupUrl: OFFER_URL,
      interviewCompensationDollars: "15",
    });

    // Historical responses (no compensationEmail row yet)
    await respond(s1.user.id, pre);
    await respond(s1.user.id, p1);
    await respond(s1.user.id, p3);
    await prisma.surveyResponse.create({
      data: {
        formId: teacherPost.id,
        kind: "POST",
        role: "TEACHER",
        answers: "{}",
        nameSnapshot: "Prof Teacher",
        emailSnapshot: "prof@uga.edu",
      },
    });

    // Export rejects PRE, TEACHER, invalid period, missing formId
    expect(
      (
        await compensationExportGet(
          new NextRequest(
            `http://localhost/api/admin/surveys/compensation-export?formId=${pre.id}`,
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await compensationExportGet(
          new NextRequest(
            `http://localhost/api/admin/surveys/compensation-export?formId=${teacherPost.id}`,
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await compensationExportGet(
          new NextRequest(
            "http://localhost/api/admin/surveys/compensation-export?period=9",
          ),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await compensationExportGet(
          new NextRequest(
            "http://localhost/api/admin/surveys/compensation-export?formId=missing",
          ),
        )
      ).status,
    ).toBe(404);

    // Backfill queues compensation email once for p3 responder
    const bf1 = await backfillCompEmailsPost(
      jsonReq(`/api/admin/surveys/${p3.id}/compensation-emails/backfill`, {}),
      { params: Promise.resolve({ id: p3.id }) },
    );
    expect(bf1.status).toBe(200);
    expect(await bf1.json()).toEqual({
      ok: true,
      queued: 1,
      skippedInvalidEmail: 0,
    });
    // Second backfill is a no-op
    const bf2 = await backfillCompEmailsPost(
      jsonReq(`/api/admin/surveys/${p3.id}/compensation-emails/backfill`, {}),
      { params: Promise.resolve({ id: p3.id }) },
    );
    expect(await bf2.json()).toEqual({
      ok: true,
      queued: 0,
      skippedInvalidEmail: 0,
    });

    // All-forms export includes p1 & p3 student POST responses, excludes PRE & TEACHER
    const allCsvRes = await compensationExportGet(
      new NextRequest("http://localhost/api/admin/surveys/compensation-export"),
    );
    expect(allCsvRes.status).toBe(200);
    const allCsv = await allCsvRes.text();
    expect(allCsv).toContain("eligible@uga.edu");
    expect(allCsv).toContain("811000123");
    expect(allCsv).toContain("PHYS 1111");
    expect(allCsv).toContain("Final exam review 1");
    expect(allCsv).toContain("$15");
    expect(allCsv).toContain("Pending");
    expect(allCsv).toContain("Period 1 post-survey");
    expect(allCsv).toContain("Period 3 post-survey");
    expect(allCsv).not.toContain("prof@uga.edu");

    // onlyWithCompensationLink=1 filters to p3 only
    const linkOnlyCsv = await (
      await compensationExportGet(
        new NextRequest(
          "http://localhost/api/admin/surveys/compensation-export?onlyWithCompensationLink=1",
        ),
      )
    ).text();
    expect(linkOnlyCsv).toContain("Period 3 post-survey");
    expect(linkOnlyCsv).not.toContain("Period 1 post-survey");
  });
});
