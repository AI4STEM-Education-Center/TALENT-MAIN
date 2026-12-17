import { describe, it, expect } from "vitest";
import {
  agreedPlaceLabel,
  completedSurveysLabel,
  normalizeCompensationAudience,
  normalizeAudience,
  normalizeStudentUsage,
  RESEARCH_EMAIL_KINDS,
  RESEARCH_EMAIL_VARIABLES,
  DEFAULT_RESEARCH_EMAIL_VERSIONS,
  filterPool,
  isDeclinedInterview,
  POOL_SOURCES,
  legacyVersions,
  matchPeople,
  mergePoolEntries,
  normalizePoolAudience,
  normalizePostSurveyAudience,
  parsePeople,
  parseVersions,
  recipientVars,
  renderResearchEmail,
  variantFor,
  versionKeyFor,
  versionKeysFor,
  type IrbPoolRow,
  type SurveyPoolRow,
} from "@/lib/research-email";
import { parseResearchEmailInput } from "@/lib/research-email-input";

const irb = (overrides: Partial<IrbPoolRow>): IrbPoolRow => ({
  userId: "u1",
  role: "STUDENT",
  decision: "AGREE",
  interviewRecordingChoice: "AUDIO_ONLY",
  signerNameSnapshot: "Ann Lee",
  signerEmailSnapshot: "ann@example.com",
  signedAt: "2026-09-01T00:00:00.000Z",
  user: { firstName: "Ann", lastName: "Lee", email: "ann@uga.edu" },
  ...overrides,
});

const optIn = (overrides: Partial<SurveyPoolRow>): SurveyPoolRow => ({
  userId: "u2",
  role: "STUDENT",
  interviewEmail: null,
  nameSnapshot: "Bo Kim",
  emailSnapshot: "bo@example.com",
  submittedAt: "2026-09-05T00:00:00.000Z",
  user: { firstName: "Bo", lastName: "Kim", email: "bo@uga.edu" },
  ...overrides,
});

describe("mergePoolEntries", () => {
  it("uses each person's latest consent decision (rows newest first)", () => {
    const pool = mergePoolEntries(
      [
        irb({ userId: "u1", decision: "DECLINE" }), // withdrew
        irb({ userId: "u1", decision: "AGREE" }),
        irb({
          userId: "u3",
          decision: "AGREE",
          user: null,
          signerNameSnapshot: "Cy Doe",
          signerEmailSnapshot: "cy@x.edu",
        }),
      ],
      [],
    );
    expect(pool.map((p) => p.key)).toEqual(["u3"]);
    expect(pool[0]).toMatchObject({
      firstName: "Cy",
      lastName: "Doe",
      email: "cy@x.edu",
    });
  });

  it("combines IRB and pre-survey agreement and prefers the survey contact email", () => {
    const pool = mergePoolEntries(
      [irb({ userId: "u1" })],
      [
        optIn({ userId: "u1", interviewEmail: "ann.personal@gmail.com" }),
        optIn({ userId: "u2" }),
      ],
    );
    const ann = pool.find((p) => p.key === "u1")!;
    expect(ann).toMatchObject({
      viaIrb: true,
      viaSurvey: true,
      consentLevel: "AUDIO_ONLY",
      email: "ann.personal@gmail.com",
    });
    const bo = pool.find((p) => p.key === "u2")!;
    expect(bo).toMatchObject({
      viaIrb: false,
      viaSurvey: true,
      email: "bo@uga.edu",
      consentLevel: null,
    });
    expect(agreedPlaceLabel(ann)).toBe(
      "the IRB consent form and the pre-survey",
    );
    expect(variantFor(ann)).toBe("IRB");
    expect(variantFor(bo)).toBe("SURVEY");
  });
});

describe("filterPool", () => {
  const pool = mergePoolEntries(
    [
      irb({ userId: "a", interviewRecordingChoice: "NO_INTERVIEW" }),
      irb({ userId: "b", interviewRecordingChoice: "VIDEO_AUDIO" }),
      irb({ userId: "d", interviewRecordingChoice: "NO_INTERVIEW" }),
      irb({ userId: "t", role: "TEACHER" }),
    ],
    [optIn({ userId: "c" }), optIn({ userId: "d" })],
  );
  const keys = (a: unknown) =>
    filterPool(pool, normalizePoolAudience(a))
      .map((p) => p.key)
      .sort();

  it("only reaches people who agreed to an interview", () => {
    // "a" agreed to the study but not to an interview; "d" said no interview
    // on the IRB form but opted in on the pre-survey.
    expect(keys({ roles: ["STUDENT"] })).toEqual(["b", "c", "d"]);
    expect(keys({ roles: ["TEACHER"] })).toEqual(["t"]);
  });

  it("filters by source, with the recording level narrowing the IRB route only", () => {
    expect(keys({ roles: ["STUDENT"], sources: ["SURVEY"] })).toEqual([
      "c",
      "d",
    ]);
    expect(keys({ roles: ["STUDENT"], sources: ["IRB"] })).toEqual(["b"]);
    expect(
      keys({ roles: ["STUDENT"], consentLevels: ["AUDIO_ONLY", "NONE"] }),
    ).toEqual(["c", "d"]);
    expect(
      normalizePoolAudience({ consentLevels: ["NO_INTERVIEW", "NONE"] })
        .consentLevels,
    ).toEqual([]);
  });

  it("adds students who agreed to the IRB but declined an interview only when DECLINED is selected", () => {
    const declinedPool = mergePoolEntries(
      [
        irb({ userId: "a", interviewRecordingChoice: "NO_INTERVIEW" }),
        irb({ userId: "b", interviewRecordingChoice: "VIDEO_AUDIO" }),
        irb({ userId: "d", interviewRecordingChoice: "NO_INTERVIEW" }),
        irb({
          userId: "t",
          role: "TEACHER",
          interviewRecordingChoice: "NO_INTERVIEW",
        }),
        irb({ userId: "w", decision: "DECLINE" }),
      ],
      [optIn({ userId: "d" })],
    );
    const pick = (a: unknown) =>
      filterPool(declinedPool, normalizePoolAudience(a))
        .map((p) => p.key)
        .sort();
    // "d" opted in on the pre-survey, so it is not a declined student; teachers
    // and people who declined the study itself never qualify.
    expect(
      pick({ roles: ["STUDENT", "TEACHER"], sources: ["DECLINED"] }),
    ).toEqual(["a"]);
    expect(
      pick({ roles: ["STUDENT"], sources: ["IRB", "SURVEY", "DECLINED"] }),
    ).toEqual(["a", "b", "d"]);
    expect(pick({ roles: ["STUDENT"] })).toEqual(["b", "d"]);
    expect(
      normalizePoolAudience({ sources: ["DECLINED", "IRB", "NOPE"] }).sources,
    ).toEqual(["IRB", "DECLINED"]);
    expect(normalizePoolAudience({}).sources).toEqual(["IRB", "SURVEY"]);
  });
});

describe("specific people", () => {
  it("parses emails and IDs from text or arrays, lowercased and de-duplicated", () => {
    expect(
      parsePeople(" Ann@UGA.edu, bo@uga.edu;\n\nann@uga.edu  cuid1 "),
    ).toEqual(["ann@uga.edu", "bo@uga.edu", "cuid1"]);
    expect(parsePeople(["A@x.com", 3, "b@x.com"])).toEqual([
      "a@x.com",
      "b@x.com",
    ]);
    expect(normalizePoolAudience({}).people).toEqual([]);
    expect(normalizePostSurveyAudience({ people: "x@uga.edu" }).people).toEqual(
      ["x@uga.edu"],
    );
  });

  it("keeps a chosen study period and defaults to the lowest enabled one", () => {
    expect(normalizePostSurveyAudience({}).period).toBeNull();
    expect(normalizePostSurveyAudience({ period: 2 }).period).toBe(2);
    expect(normalizePostSurveyAudience({ period: "2" }).period).toBeNull();
    expect(normalizePostSurveyAudience({ period: 5 }).period).toBeNull();
  });

  it("matches by contact email, account email, or user ID and reports the rest", () => {
    const recipients = [
      { userId: "u1", email: "ann.contact@gmail.com" },
      { userId: "u2", email: "bo@uga.edu" },
      { userId: null, email: "gone@uga.edu" },
    ];
    const { matched, unmatched } = matchPeople(
      recipients,
      ["ann@uga.edu", "u2", "gone@uga.edu", "nobody@uga.edu"],
      [
        { id: "u1", email: "Ann@uga.edu" },
        { id: "u2", email: "bo@uga.edu" },
      ],
    );
    expect(matched).toEqual(recipients);
    expect(unmatched).toEqual(["nobody@uga.edu"]);

    expect(
      matchPeople(
        recipients,
        ["bo@uga.edu"],
        [{ id: "u2", email: "bo@uga.edu" }],
      ).matched,
    ).toEqual([recipients[1]]);
  });
});

describe("versions", () => {
  it("gives post-survey one version per role and the interview two", () => {
    expect(versionKeysFor("POST_SURVEY", ["STUDENT", "TEACHER"])).toEqual([
      "STUDENT",
      "TEACHER",
    ]);
    expect(versionKeysFor("POOL", ["TEACHER"])).toEqual([
      "TEACHER_IRB",
      "TEACHER_SURVEY",
    ]);
    expect(
      versionKeyFor("POST_SURVEY", { role: "TEACHER", viaIrb: true }),
    ).toBe("TEACHER");
    expect(versionKeyFor("POOL", { role: "STUDENT", viaIrb: true })).toBe(
      "STUDENT_IRB",
    );
    expect(versionKeyFor("POOL", { role: "TEACHER", viaIrb: false })).toBe(
      "TEACHER_SURVEY",
    );
  });

  it("uses the declined-interview version only for declined students and only when that group is selected", () => {
    const declined = {
      role: "STUDENT" as const,
      viaIrb: true,
      viaSurvey: false,
      consentLevel: "NO_INTERVIEW",
    };
    expect(isDeclinedInterview(declined)).toBe(true);
    expect(isDeclinedInterview({ ...declined, viaSurvey: true })).toBe(false);
    expect(isDeclinedInterview({ ...declined, role: "TEACHER" })).toBe(false);
    expect(versionKeyFor("POOL", declined)).toBe("STUDENT_DECLINED");
    expect(versionKeyFor("POOL", { ...declined, viaSurvey: true })).toBe(
      "STUDENT_IRB",
    );
    expect(versionKeyFor("POST_SURVEY", declined)).toBe("STUDENT");
    expect(versionKeysFor("POOL", ["STUDENT"])).toEqual([
      "STUDENT_IRB",
      "STUDENT_SURVEY",
    ]);
    expect(
      versionKeysFor("POOL", ["STUDENT", "TEACHER"], ["DECLINED"]),
    ).toEqual(["STUDENT_DECLINED"]);
    expect(
      versionKeysFor("POOL", ["STUDENT", "TEACHER"], [...POOL_SOURCES]),
    ).toEqual([
      "STUDENT_IRB",
      "STUDENT_SURVEY",
      "STUDENT_DECLINED",
      "TEACHER_IRB",
      "TEACHER_SURVEY",
    ]);
  });

  it("requires the declined-interview version only when that group is selected", () => {
    const base = {
      kind: "POOL",
      replyTo: "research@uga.edu",
      versions: {
        STUDENT_IRB: { subject: "S", body: "B" },
        STUDENT_SURVEY: { subject: "S", body: "B" },
      },
    };
    expect(
      parseResearchEmailInput(
        { ...base, audience: { roles: ["STUDENT"] } },
        true,
      ).ok,
    ).toBe(true);
    const missing = parseResearchEmailInput(
      {
        ...base,
        audience: { roles: ["STUDENT"], sources: ["IRB", "DECLINED"] },
      },
      true,
    );
    expect(missing).toMatchObject({
      ok: false,
      error: expect.stringContaining("declined-interview"),
    });
    const ok = parseResearchEmailInput(
      {
        ...base,
        versions: {
          ...base.versions,
          STUDENT_DECLINED: { subject: "S", body: "B" },
        },
        audience: { roles: ["STUDENT"], sources: ["DECLINED"] },
      },
      true,
    );
    expect(ok.ok && ok.value.sendKeys).toEqual(["STUDENT_DECLINED"]);
  });

  it("ships a default for every version, with a survey link where needed", () => {
    for (const kind of RESEARCH_EMAIL_KINDS)
      for (const key of versionKeysFor(
        kind,
        ["STUDENT", "TEACHER"],
        POOL_SOURCES,
      )) {
        const v = DEFAULT_RESEARCH_EMAIL_VERSIONS[kind][key]!;
        expect(v.subject.trim() && v.body.trim()).toBeTruthy();
        if (kind === "POST_SURVEY") expect(v.body).toContain("{{surveyLink}}");
      }
    expect(DEFAULT_RESEARCH_EMAIL_VERSIONS.POOL.STUDENT_IRB?.subject).toBe(
      "Invitation to share your experience with {{appName}}",
    );
  });

  it("drops keys another kind uses", () => {
    expect(
      parseVersions(
        "POST_SURVEY",
        JSON.stringify({
          STUDENT: { subject: "S", body: "B" },
          STUDENT_IRB: { subject: "x", body: "y" },
        }),
      ),
    ).toEqual({ STUDENT: { subject: "S", body: "B" } });
  });
});

describe("renderResearchEmail", () => {
  const versions = {
    STUDENT_SURVEY: {
      subject: "Hi {{firstName}}",
      body: "You agreed via {{agreedPlace}} ({{consentLevel}}). {{surveyLink}}",
    },
  };

  it("substitutes variables", () => {
    const vars = recipientVars(
      {
        firstName: "Bo",
        lastName: "Kim",
        role: "STUDENT",
        viaIrb: false,
        viaSurvey: true,
        consentLevel: null,
      },
      "AI4Talent",
      { surveyLink: "https://x/survey/abc" },
    );
    const out = renderResearchEmail(versions, "STUDENT_SURVEY", vars);
    expect(out.subject).toBe("Hi Bo");
    expect(out.text).toBe(
      "You agreed via the pre-survey (). https://x/survey/abc",
    );
  });

  it("fills the consent level only for IRB agreement", () => {
    const vars = recipientVars(
      {
        firstName: "Ann",
        lastName: "Lee",
        role: "TEACHER",
        viaIrb: true,
        viaSurvey: false,
        consentLevel: "TRANSCRIPT_ONLY",
      },
      "AI4Talent",
    );
    expect(vars.consentLevel).toMatch(/transcribed/);
    expect(vars.role).toBe("Teacher");
  });

  it("keeps a subject on one line", () => {
    const out = renderResearchEmail(
      { STUDENT: { subject: "{{name}}", body: "" } },
      "STUDENT",
      { name: "Evil\r\nBcc: x@y.z" },
    );
    expect(out.subject).toBe("Evil Bcc: x@y.z");
  });

  it("renders legacy campaigns, falling back to the other version", () => {
    const legacy = legacyVersions({
      irbSubject: "Hi {{firstName}}",
      irbBody: "IRB body",
      surveySubject: "",
      surveyBody: "",
    });
    expect(renderResearchEmail(legacy, "SURVEY", { firstName: "Bo" })).toEqual({
      subject: "Hi Bo",
      text: "IRB body",
    });
  });
});

describe("parseResearchEmailInput", () => {
  const post = {
    kind: "POST_SURVEY",
    replyTo: "",
    versions: {
      STUDENT: { subject: "S", body: "Go: {{surveyLink}}" },
      TEACHER: { subject: "T", body: "no link yet" },
    },
    attachments: [],
    audience: { roles: ["STUDENT"], target: "ALL" },
  };
  const interview = {
    kind: "POOL",
    replyTo: "team@uga.edu",
    versions: {
      STUDENT_IRB: { subject: "S", body: "B" },
      STUDENT_SURVEY: { subject: "S", body: "B" },
    },
    attachments: [],
    audience: { roles: ["STUDENT"] },
  };

  it("lets a post-survey email go out without a reply-to", () => {
    expect(parseResearchEmailInput(post, true).ok).toBe(true);
  });

  it("requires a reply-to address to send the interview email", () => {
    expect(parseResearchEmailInput(interview, true).ok).toBe(true);
    const r = parseResearchEmailInput({ ...interview, replyTo: "" }, true);
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringMatching(/reply-to/),
    });
    expect(
      parseResearchEmailInput({ ...interview, replyTo: "" }, false).ok,
    ).toBe(true);
  });

  it("requires {{surveyLink}} in every post-survey version that will send", () => {
    const r = parseResearchEmailInput(
      { ...post, audience: { roles: ["STUDENT", "TEACHER"], target: "ALL" } },
      true,
    );
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Teacher email.*surveyLink/),
    });
  });

  it("requires both interview versions for each selected role", () => {
    const r = parseResearchEmailInput(
      { ...interview, audience: { roles: ["STUDENT", "TEACHER"] } },
      true,
    );
    expect(r).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Teacher · IRB version/),
    });
  });

  it("rejects an invalid reply-to even for drafts", () => {
    expect(
      parseResearchEmailInput({ ...post, replyTo: "nope" }, false).ok,
    ).toBe(false);
  });
});

describe("compensation emails", () => {
  it("normalizes a student-only audience with safe defaults", () => {
    expect(normalizeCompensationAudience(null)).toEqual({
      roles: ["STUDENT"],
      periods: [1, 2, 3],
      match: "ANY",
      excludePreviouslyEmailed: true,
      people: [],
      studentUsage: normalizeStudentUsage(undefined),
    });
    expect(
      normalizeCompensationAudience({
        roles: ["TEACHER"],
        periods: [2, 1, 2, "1", 9],
        match: "ALL",
        excludePreviouslyEmailed: false,
        people: "ANN@uga.edu; ann@uga.edu",
      }),
    ).toEqual({
      roles: ["STUDENT"],
      periods: [1, 2],
      match: "ALL",
      excludePreviouslyEmailed: false,
      people: ["ann@uga.edu"],
      studentUsage: normalizeStudentUsage(undefined),
    });
    expect(
      normalizeAudience("COMPENSATION", {
        periods: ["2"],
        match: "bad",
        excludePreviouslyEmailed: "false",
      }),
    ).toEqual(normalizeCompensationAudience({}));
    expect(normalizeAudience("POOL", {})).toEqual(normalizePoolAudience({}));
    expect(normalizeAudience("POST_SURVEY", {})).toEqual(
      normalizePostSurveyAudience({}),
    );
  });

  it("labels completed periods once in study order", () => {
    expect(completedSurveysLabel([])).toBe("");
    expect(completedSurveysLabel([1])).toBe("the Period 1 post-survey");
    expect(completedSurveysLabel([2])).toBe("the Period 2 post-survey");
    expect(completedSurveysLabel([3])).toBe("the Period 3 post-survey");
    expect(completedSurveysLabel([2, 1, 2, 0])).toBe(
      "the Period 1 post-survey and the Period 2 post-survey",
    );
    expect(completedSurveysLabel([3, 1, 2, 2, 9])).toBe(
      "the Period 1 post-survey, the Period 2 post-survey, and the Period 3 post-survey",
    );
  });

  it("has one student version and compensation-specific variables", () => {
    expect(versionKeysFor("COMPENSATION", ["STUDENT", "TEACHER"])).toEqual([
      "STUDENT",
    ]);
    expect(
      versionKeyFor("COMPENSATION", { role: "STUDENT", viaIrb: false }),
    ).toBe("STUDENT");
    expect(
      parseVersions("COMPENSATION", {
        STUDENT: { subject: "S", body: "B" },
        TEACHER: { subject: "T", body: "B" },
      }),
    ).toEqual({ STUDENT: { subject: "S", body: "B" } });
    const variables = RESEARCH_EMAIL_VARIABLES.filter((v) =>
      v.kinds.includes("COMPENSATION"),
    ).map((v) => v.name);
    expect(variables).toEqual([
      "name",
      "firstName",
      "lastName",
      "role",
      "appName",
      "completedSurveys",
      "completedCount",
    ]);
  });

  it("requires a valid reply-to and student copy for sends, without a survey link", () => {
    const input = {
      kind: "COMPENSATION",
      replyTo: "research@uga.edu",
      versions: DEFAULT_RESEARCH_EMAIL_VERSIONS.COMPENSATION,
      audience: { roles: ["TEACHER"] },
    };
    const parsed = parseResearchEmailInput(input, true);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.sendKeys).toEqual(["STUDENT"]);
    expect(
      parseResearchEmailInput({ ...input, replyTo: "" }, true),
    ).toMatchObject({
      ok: false,
      error: expect.stringMatching(/reply-to.*compensation/),
    });
    expect(parseResearchEmailInput({ ...input, replyTo: "" }, false).ok).toBe(
      true,
    );
    expect(parseResearchEmailInput({ ...input, replyTo: "bad" }, true).ok).toBe(
      false,
    );
    for (const version of [
      { subject: "", body: "B" },
      { subject: "S", body: "" },
    ]) {
      expect(
        parseResearchEmailInput(
          { ...input, versions: { STUDENT: version } },
          true,
        ),
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining("Student email"),
      });
    }
    expect(input.versions.STUDENT?.body).not.toContain("surveyLink");
  });

  it("renders compensationNotice and legacy interviewNotice exactly once and inserts for legacy drafts", () => {
    const withPlaceholder = DEFAULT_RESEARCH_EMAIL_VERSIONS.POST_SURVEY;
    const notice =
      "After completing the survey, you will receive a link to the compensation form to claim your $15 compensation.";

    const renderedWithNotice = renderResearchEmail(withPlaceholder, "STUDENT", {
      firstName: "Alex",
      appName: "AI4Talent",
      surveyLink: "https://ai4talent.org/survey/abc",
      compensationNotice: notice,
      interviewNotice: notice,
    });
    expect(renderedWithNotice.text.split(notice).length - 1).toBe(1);
    expect(renderedWithNotice.text).not.toContain("{{compensationNotice}}");

    // Legacy saved DB vars that only carry `interviewNotice` still populate {{compensationNotice}} once
    const fromLegacyVarOnly = renderResearchEmail(withPlaceholder, "STUDENT", {
      firstName: "Alex",
      appName: "AI4Talent",
      surveyLink: "https://ai4talent.org/survey/abc",
      interviewNotice: notice,
    });
    expect(fromLegacyVarOnly.text.split(notice).length - 1).toBe(1);

    // Legacy template using {{interviewNotice}} also renders once
    const legacyPlaceholderDraft = {
      STUDENT: {
        subject: "Survey",
        body: "Hi {{firstName}},\n\n{{interviewNotice}}\n\n{{surveyLink}}",
      },
    };
    const renderedLegacy = renderResearchEmail(
      legacyPlaceholderDraft,
      "STUDENT",
      {
        firstName: "Alex",
        surveyLink: "https://ai4talent.org/survey/abc",
        compensationNotice: notice,
      },
    );
    expect(renderedLegacy.text).toBe(
      `Hi Alex,\n\n${notice}\n\nhttps://ai4talent.org/survey/abc`,
    );

    const renderedWithoutNotice = renderResearchEmail(
      withPlaceholder,
      "STUDENT",
      {
        firstName: "Alex",
        appName: "AI4Talent",
        surveyLink: "https://ai4talent.org/survey/abc",
        compensationNotice: "",
      },
    );
    expect(renderedWithoutNotice.text).not.toContain("compensation");
    expect(renderedWithoutNotice.text).not.toContain("{{compensationNotice}}");
    expect(renderedWithoutNotice.text).not.toContain("\n\n\n");

    const legacyDraft = {
      STUDENT: {
        subject: "Survey",
        body: "Hi {{firstName}},\n\nYour link:\n{{surveyLink}}\n\nBest,\nTeam",
      },
    };
    const appended = renderResearchEmail(legacyDraft, "STUDENT", {
      firstName: "Alex",
      surveyLink: "https://ai4talent.org/survey/abc",
      compensationNotice: notice,
    });
    expect(appended.text).toBe(
      `Hi Alex,\n\n${notice}\n\nYour link:\nhttps://ai4talent.org/survey/abc\n\nBest,\nTeam`,
    );

    const unchanged = renderResearchEmail(legacyDraft, "STUDENT", {
      firstName: "Alex",
      surveyLink: "https://ai4talent.org/survey/abc",
      compensationNotice: "",
    });
    expect(unchanged.text).toBe(
      "Hi Alex,\n\nYour link:\nhttps://ai4talent.org/survey/abc\n\nBest,\nTeam",
    );

    // Removing an empty {{compensationNotice}} preserves intentional extra spacing elsewhere
    const customSpacing = {
      STUDENT: {
        subject: "Survey",
        body: "Hi {{firstName}},\n\n\nIntentional gap.\n\n{{compensationNotice}}\n\n{{surveyLink}}",
      },
    };
    expect(
      renderResearchEmail(customSpacing, "STUDENT", {
        firstName: "Alex",
        surveyLink: "https://ai4talent.org/survey/abc",
        compensationNotice: "",
      }).text,
    ).toBe(
      "Hi Alex,\n\n\nIntentional gap.\n\nhttps://ai4talent.org/survey/abc",
    );

    expect(
      normalizePostSurveyAudience({ period: 3, quizIds: ["q1", " q2 ", "q1"] }),
    ).toMatchObject({
      period: 3,
      quizIds: ["q1", "q2"],
    });
  });
});

describe("student usage filter normalization", () => {
  it("leaves old audiences unfiltered and persists valid settings for every email kind", () => {
    expect(normalizeStudentUsage(undefined).minimumSeconds).toBe(0);
    const studentUsage = {
      minimumSeconds: 45,
      materials: false,
      simulations: true,
      mode: "SEPARATE",
    };
    for (const kind of RESEARCH_EMAIL_KINDS) {
      expect(normalizeAudience(kind, { studentUsage }).studentUsage).toEqual(
        studentUsage,
      );
    }
  });

  it("normalizes invalid seconds and always keeps a usage category selected", () => {
    for (const minimumSeconds of [-1, NaN, Infinity, "10", null]) {
      expect(normalizeStudentUsage({ minimumSeconds }).minimumSeconds).toBe(0);
    }
    expect(normalizeStudentUsage({ minimumSeconds: 12.8 }).minimumSeconds).toBe(
      12,
    );
    expect(
      normalizeStudentUsage({ materials: false, simulations: false }),
    ).toMatchObject({ materials: true, simulations: false });
  });
});
