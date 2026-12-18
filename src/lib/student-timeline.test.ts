import { describe, expect, it } from "vitest";
import {
  buildDayRenderNodes,
  buildStudentDirectorySearchParams,
  collapseRepeatRuns,
  decodeTimelineCursor,
  describeStudentDirectoryFilters,
  encodeTimelineCursor,
  groupTimelineByDay,
  isSingleQuestionPracticeName,
  matchEventToRecording,
  normalizeUgaIdQuery,
  parseStudentDirectoryParams,
  parseStudentTimelineParams,
  sanitizeReplayEntryPath,
  type RecordingWindow,
  type StudentTimelineEvent,
} from "./student-timeline";

const T0 = Date.UTC(2026, 10, 10, 14, 0, 0);

function makeEvent(
  overrides: Partial<StudentTimelineEvent> & {
    id: string;
    timestampMs: number;
  },
): StudentTimelineEvent {
  const source = overrides.source ?? "material";
  return {
    eventKey: `${source}:${overrides.id}`,
    source,
    category: overrides.category ?? "material",
    timestamp: new Date(overrides.timestampMs).toISOString(),
    endedAt: null,
    durationMs: 60_000,
    title: overrides.title ?? `Event ${overrides.id}`,
    subtitle: null,
    classId: null,
    className: null,
    quizId: null,
    quizName: null,
    badges: [],
    metrics: [],
    detailPreview: null,
    expandableDetail: null,
    action: null,
    replayMatch: null,
    ...overrides,
  };
}

describe("parseStudentDirectoryParams", () => {
  it("parses valid directory params and round-trips through URLSearchParams", () => {
    const sp = new URLSearchParams(
      "q=Alice&classId=c1&quizId=q1,q2&quizMatch=all&feature=simulation,replay&featureMatch=any&consent=AGREE&excludePromptExempt=1&sort=replays&page=2&pageSize=50",
    );
    const parsed = parseStudentDirectoryParams(sp, { strict: true });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value).toEqual({
      q: "Alice",
      classId: "c1",
      quizIds: ["q1", "q2"],
      quizMatch: "all",
      features: ["simulation", "replay"],
      featureMatch: "any",
      tagIds: [],
      tagMatch: "any",
      hasDescription: false,
      consent: "AGREE",
      excludePromptExempt: true,
      sort: "replays",
      page: 2,
      pageSize: 50,
    });
    expect(buildStudentDirectorySearchParams(parsed.value).toString()).toBe(
      sp.toString(),
    );
  });

  it("rejects duplicate params, invalid enums, and over-limit quiz lists in strict mode", () => {
    const dup = new URLSearchParams();
    dup.append("sort", "name");
    dup.append("sort", "replays");
    expect(parseStudentDirectoryParams(dup, { strict: true }).ok).toBe(false);

    expect(
      parseStudentDirectoryParams(new URLSearchParams("feature=bogus"), {
        strict: true,
      }).ok,
    ).toBe(false);

    const many = Array.from({ length: 21 }, (_, i) => `q${i}`).join(",");
    expect(
      parseStudentDirectoryParams(new URLSearchParams(`quizId=${many}`), {
        strict: true,
      }).ok,
    ).toBe(false);
  });

  it("falls back safely in non-strict server-component mode", () => {
    const parsed = parseStudentDirectoryParams(
      { sort: "invalid", page: "-5", feature: "simulation,nope" },
      { strict: false },
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.sort).toBe("lastActive");
    expect(parsed.value.page).toBe(1);
    expect(parsed.value.features).toEqual(["simulation"]);
  });
});

describe("parseStudentTimelineParams & cursor codec", () => {
  it("encodes and decodes keyset cursors and rejects malformed ones", () => {
    const encoded = encodeTimelineCursor({
      ts: T0,
      src: "quiz_run",
      id: "att-1",
    });
    expect(decodeTimelineCursor(encoded)).toEqual({
      ts: T0,
      src: "quiz_run",
      id: "att-1",
    });
    expect(decodeTimelineCursor("not-valid-json")).toBeNull();
    expect(
      decodeTimelineCursor(
        Buffer.from(JSON.stringify({ ts: T0, src: "bogus", id: "x" })).toString(
          "base64url",
        ),
      ),
    ).toBeNull();
  });

  it("validates half-open ISO timestamps and order in strict mode", () => {
    const good = parseStudentTimelineParams(
      new URLSearchParams(
        "category=simulation,replay&from=2026-11-01T00:00:00.000Z&to=2026-11-10T00:00:00.000Z&order=asc&limit=50",
      ),
      { strict: true },
    );
    expect(good.ok).toBe(true);

    const inverted = parseStudentTimelineParams(
      new URLSearchParams(
        "from=2026-11-12T00:00:00.000Z&to=2026-11-10T00:00:00.000Z",
      ),
      { strict: true },
    );
    expect(inverted.ok).toBe(false);

    const noTz = parseStudentTimelineParams(
      new URLSearchParams("from=2026-11-10"),
      { strict: true },
    );
    expect(noTz.ok).toBe(false);
  });
});

describe("matchEventToRecording", () => {
  const recA: RecordingWindow = {
    recordingId: "rec-a",
    startedAtMs: T0,
    lastEventAtMs: T0 + 300_000,
    areas: ["quiz", "post_quiz"],
    chunks: [
      { firstEventAtMs: T0, lastEventAtMs: T0 + 60_000 },
      { firstEventAtMs: T0 + 240_000, lastEventAtMs: T0 + 300_000 },
    ],
  };

  it("matches within chunk bounds and avoids upload gaps beyond tolerance", () => {
    const inside = matchEventToRecording(
      {
        source: "quiz_run",
        category: "quiz_completed",
        timestampMs: T0 + 30_000,
      },
      [recA],
    );
    expect(inside).toEqual({
      recordingId: "rec-a",
      targetTimestampMs: T0 + 30_000,
      approxOffsetMs: 30_000,
      approximate: true,
    });

    // T0 + 150s is 90s from both chunks (> 60s tolerance) → gap, no false jump.
    const inGap = matchEventToRecording(
      {
        source: "quiz_run",
        category: "quiz_completed",
        timestampMs: T0 + 150_000,
      },
      [recA],
    );
    expect(inGap).toBeNull();
  });

  it("prefers matching area when recordings overlap and suppresses ambiguous ties", () => {
    const recB: RecordingWindow = {
      recordingId: "rec-b",
      startedAtMs: T0,
      lastEventAtMs: T0 + 60_000,
      areas: ["simulation"],
      chunks: [{ firstEventAtMs: T0, lastEventAtMs: T0 + 60_000 }],
    };
    const simMatch = matchEventToRecording(
      {
        source: "simulation",
        category: "simulation",
        timestampMs: T0 + 20_000,
      },
      [recA, recB],
    );
    expect(simMatch?.recordingId).toBe("rec-b");

    // Two identical-area overlapping recordings → ambiguous → suppressed.
    const recC: RecordingWindow = { ...recB, recordingId: "rec-c" };
    const tied = matchEventToRecording(
      {
        source: "simulation",
        category: "simulation",
        timestampMs: T0 + 20_000,
      },
      [recB, recC],
    );
    expect(tied).toBeNull();
  });

  it("prioritizes exact chunk overlap over a nearby non-overlapping recording even with matching area", () => {
    const exactOverlap: RecordingWindow = {
      recordingId: "rec-exact",
      startedAtMs: T0,
      lastEventAtMs: T0 + 60_000,
      areas: ["quiz"],
      chunks: [{ firstEventAtMs: T0, lastEventAtMs: T0 + 60_000 }],
    };
    const nearbyNonOverlapping: RecordingWindow = {
      recordingId: "rec-nearby",
      startedAtMs: T0 + 75_000,
      lastEventAtMs: T0 + 120_000,
      areas: ["simulation"],
      chunks: [{ firstEventAtMs: T0 + 75_000, lastEventAtMs: T0 + 120_000 }],
    };
    const match = matchEventToRecording(
      {
        source: "simulation",
        category: "simulation",
        timestampMs: T0 + 50_000,
      },
      [nearbyNonOverlapping, exactOverlap],
    );
    expect(match?.recordingId).toBe("rec-exact");
    expect(match?.approxOffsetMs).toBe(50_000);
  });
});

describe("timeline visual grouping & helpers", () => {
  it("nests correlated events under recordings and collapses long repeat runs", () => {
    const rec = makeEvent({
      id: "r1",
      source: "replay",
      category: "replay",
      timestampMs: T0,
    });
    const mats = [1, 2, 3, 4].map((n) =>
      makeEvent({
        id: `m${n}`,
        source: "material",
        category: "material",
        timestampMs: T0 + n * 1000,
        replayMatch: {
          recordingId: "r1",
          targetTimestampMs: T0 + n * 1000,
          approxOffsetMs: n * 1000,
          approximate: true,
        },
      }),
    );
    const nodes = buildDayRenderNodes([rec, ...mats], {
      groupByRecording: true,
      collapseThreshold: 4,
    });
    expect(nodes).toHaveLength(1);
    expect(nodes[0].kind).toBe("recording_group");
    if (nodes[0].kind === "recording_group") {
      expect(nodes[0].childCount).toBe(4);
      expect(nodes[0].children).toHaveLength(1);
      expect(nodes[0].children[0].kind).toBe("repeat_run");
    }

    expect(collapseRepeatRuns(mats, 4)[0].kind).toBe("repeat_run");

    // Grouping works even when the replay event itself is on another page and supplied via referencedRecordings.
    const fromRef = buildDayRenderNodes(mats, {
      groupByRecording: true,
      collapseThreshold: 4,
      referencedRecordings: { r1: rec },
    });
    expect(fromRef).toHaveLength(1);
    expect(fromRef[0].kind).toBe("recording_group");
    if (fromRef[0].kind === "recording_group") {
      expect(fromRef[0].recording.id).toBe("r1");
      expect(fromRef[0].childCount).toBe(4);
    }
  });

  it("groups by day, sanitizes paths, detects single-question practice, and describes filters", () => {
    const groups = groupTimelineByDay(
      [
        makeEvent({ id: "a", timestampMs: T0 }),
        makeEvent({ id: "b", timestampMs: T0 + 86_400_000 }),
      ],
      (ms) => {
        const key = new Date(ms).toISOString().slice(0, 10);
        return { key, label: key };
      },
    );
    expect(groups.map((g) => g.dayKey)).toEqual(["2026-11-10", "2026-11-11"]);

    expect(sanitizeReplayEntryPath("/student/quiz/1?token=abc#sec")).toBe(
      "/student/quiz/1",
    );
    expect(normalizeUgaIdQuery("#811-123-456")).toBe("811123456");
    expect(isSingleQuestionPracticeName("Var A (Coach practice)")).toBe(true);
    expect(
      isSingleQuestionPracticeName("Var A (Study assistant practice)"),
    ).toBe(true);
    expect(isSingleQuestionPracticeName("Var A")).toBe(false);

    const parsed = parseStudentDirectoryParams(
      new URLSearchParams("quizId=q1,q2&feature=simulation,replay"),
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(
        describeStudentDirectoryFilters(parsed.value, 12, {
          classNames: new Map(),
          quizNames: new Map([
            ["q1", "Kinematics"],
            ["q2", "Forces"],
          ]),
        }),
      ).toContain(
        '12 students who participated in "Kinematics" or "Forces" · used all of Simulations, Session replays',
      );
    }
  });
});
