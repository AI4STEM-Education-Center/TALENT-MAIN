import { describe, expect, it } from "vitest";
import {
  contextKey,
  distinctStarts,
  extractOnScreenText,
  formatTimestamp,
  ftsMatchExpression,
  lexicalTerms,
  parseRankingReply,
  parseTimestamp,
  parseYouTubeId,
  parseYouTubeStartMs,
  reciprocalRankFusion,
  resolvePlayback,
  validateClipBounds,
} from "./core";

describe("parseYouTubeId", () => {
  it.each([
    ["https://www.youtube.com/watch?v=iaauRiRX4do", "iaauRiRX4do"],
    ["https://youtu.be/0efXaBr_JcU?t=262", "0efXaBr_JcU"],
    ["youtube.com/watch?v=hTz_rGP4v9Y&list=PL123", "hTz_rGP4v9Y"],
    ["https://m.youtube.com/watch?v=hTz_rGP4v9Y", "hTz_rGP4v9Y"],
    ["https://www.youtube.com/embed/hTz_rGP4v9Y", "hTz_rGP4v9Y"],
    ["https://www.youtube-nocookie.com/embed/hTz_rGP4v9Y", "hTz_rGP4v9Y"],
    ["https://www.youtube.com/shorts/hTz_rGP4v9Y", "hTz_rGP4v9Y"],
    ["hTz_rGP4v9Y", "hTz_rGP4v9Y"],
  ])("accepts %s", (input, id) => {
    expect(parseYouTubeId(input)).toBe(id);
  });

  it.each([
    "https://www.youtube.com/playlist?list=PL123",
    "https://www.youtube.com/live/abc",
    "https://evil.example.com/watch?v=hTz_rGP4v9Y",
    "https://youtube.com.evil.example/watch?v=hTz_rGP4v9Y",
    '<iframe src="https://www.youtube.com/embed/hTz_rGP4v9Y"></iframe>',
    "https://user:pw@www.youtube.com/watch?v=hTz_rGP4v9Y",
    "javascript:alert(1)",
    "https://www.youtube.com/watch?v=short",
    "",
  ])("rejects %s", (input) => {
    expect(parseYouTubeId(input)).toBeNull();
  });

  it("reads start offsets", () => {
    expect(parseYouTubeStartMs("https://youtu.be/x?t=262")).toBe(262_000);
    expect(parseYouTubeStartMs("https://youtu.be/x?t=1m30s")).toBe(90_000);
    expect(parseYouTubeStartMs("https://youtu.be/x")).toBeNull();
  });
});

describe("timestamps", () => {
  it("formats and parses", () => {
    expect(formatTimestamp(0)).toBe("0:00");
    expect(formatTimestamp(83_900)).toBe("1:23");
    expect(formatTimestamp(3_723_000)).toBe("1:02:03");
    expect(parseTimestamp("1:23")).toBe(83_000);
    expect(parseTimestamp("1:02:03")).toBe(3_723_000);
    expect(parseTimestamp("90")).toBe(90_000);
    expect(parseTimestamp("1:75")).toBeNull();
    expect(parseTimestamp("abc")).toBeNull();
  });
});

describe("validateClipBounds", () => {
  const dur = 137_021;
  it("accepts an in-range clip", () => {
    expect(validateClipBounds({ startMs: 30_000, endMs: 70_000 }, dur)).toEqual(
      {
        ok: true,
        value: { startMs: 30_000, endMs: 70_000 },
      },
    );
  });
  it.each([
    [{ startMs: -1, endMs: 10_000 }],
    [{ startMs: 0, endMs: dur + 1 }],
    [{ startMs: 10_000, endMs: 10_500 }],
    [{ startMs: 1.5, endMs: 10_000 }],
    [{ startMs: "0", endMs: 10_000 }],
  ])("rejects %j", (b) => {
    expect(validateClipBounds(b, dur).ok).toBe(false);
  });
});

describe("resolvePlayback", () => {
  it("pads a 20 s window by ten seconds each side (40 s max)", () => {
    expect(
      resolvePlayback({ startMs: 30_000, endMs: 50_000 }, 137_021),
    ).toEqual({
      startMs: 20_000,
      endMs: 60_000,
    });
  });
  it("clamps to the source", () => {
    expect(resolvePlayback({ startMs: 0, endMs: 20_000 }, 88_956)).toEqual({
      startMs: 0,
      endMs: 30_000,
    });
    expect(
      resolvePlayback({ startMs: 120_000, endMs: 137_021 }, 137_021),
    ).toEqual({
      startMs: 110_000,
      endMs: 137_021,
    });
  });
  it("caps longer windows at 40 s around the centre", () => {
    const r = resolvePlayback({ startMs: 100_000, endMs: 160_000 }, 300_000)!;
    expect(r.endMs - r.startMs).toBe(40_000);
    expect(r.startMs).toBe(110_000);
  });
  it("trims around exclusions and drops excluded evidence", () => {
    expect(
      resolvePlayback({ startMs: 30_000, endMs: 50_000 }, 137_021, [
        { startMs: 55_000, endMs: 70_000 },
      ]),
    ).toEqual({ startMs: 20_000, endMs: 55_000 });
    expect(
      resolvePlayback({ startMs: 30_000, endMs: 50_000 }, 137_021, [
        { startMs: 25_000, endMs: 60_000 },
      ]),
    ).toBeNull();
    expect(
      resolvePlayback({ startMs: 30_000, endMs: 50_000 }, 137_021, [
        { startMs: 35_000, endMs: 40_000 },
      ]),
    ).toBeNull();
  });
});

describe("reciprocalRankFusion", () => {
  it("sums 1/(10+rank) across paths, top ten each", () => {
    const fused = reciprocalRankFusion([
      { name: "lexical", ids: ["a", "b", "c"] },
      { name: "text", ids: ["b", "a"] },
      {
        name: "media",
        ids: Array.from({ length: 12 }, (_, i) => (i === 11 ? "c" : `m${i}`)),
      },
    ]);
    const a = fused.find((f) => f.id === "a")!;
    const b = fused.find((f) => f.id === "b")!;
    expect(a.score).toBeCloseTo(1 / 11 + 1 / 12);
    expect(b.score).toBeCloseTo(1 / 12 + 1 / 11);
    // "c" was 12th in media, outside the top ten: only lexical counts.
    expect(fused.find((f) => f.id === "c")!.ranks).toEqual({ lexical: 3 });
    // equal scores: best single-path rank wins, then id
    expect(fused.slice(0, 2).map((f) => f.id)).toEqual(["a", "b"]);
  });
});

describe("distinctStarts", () => {
  it("drops same-video starts closer than 20 s and keeps five", () => {
    const items = [
      { revisionId: "r1", startMs: 30_000 },
      { revisionId: "r1", startMs: 40_000 },
      { revisionId: "r2", startMs: 40_000 },
      { revisionId: "r1", startMs: 50_000 },
      { revisionId: "r1", startMs: 0 },
      { revisionId: "r1", startMs: 80_000 },
      { revisionId: "r1", startMs: 110_000 },
    ];
    expect(
      distinctStarts(items).map((i) => `${i.revisionId}@${i.startMs}`),
    ).toEqual(["r1@30000", "r2@40000", "r1@50000", "r1@0", "r1@80000"]);
  });
});

describe("parseRankingReply", () => {
  it("accepts a fenced permutation and maps to zero-based indices", () => {
    expect(parseRankingReply("```json\n[1, 3, 4, 2, 5]\n```", 5)).toEqual([
      0, 2, 3, 1, 4,
    ]);
  });
  it("completes a partial ranking in fused order", () => {
    expect(parseRankingReply("[3]", 4)).toEqual([2, 0, 1, 3]);
  });
  it.each(["[1, 1, 2]", "[0, 1]", "[6]", "no numbers", "[]", "[1.5]"])(
    "rejects %s",
    (t) => {
      expect(parseRankingReply(t, 5)).toBeNull();
    },
  );
});

describe("lexical helpers", () => {
  it("drops stop words and builds a quoted OR expression", () => {
    expect(lexicalTerms("Why does the wheel stop on the FLOOR?")).toEqual([
      "floor",
      "stop",
      "wheel",
    ]);
    expect(ftsMatchExpression("the a of")).toBeNull();
    // User-typed FTS syntax is neutralised: every term is quoted, operators dropped.
    expect(ftsMatchExpression('red "cart" OR x NOT y*')).toBe(
      '"cart" OR "not" OR "red" OR "x" OR "y"',
    );
  });
  it("normalises context keys", () => {
    expect(contextKey("  Angular   Momentum ")).toBe("angular momentum");
  });
  it("pulls quoted on-screen text", () => {
    expect(
      extractOnScreenText(
        'Title reads "FORCE NEWTON\'S SECOND LAW" and “F = ma”.',
      ),
    ).toEqual(["FORCE NEWTON'S SECOND LAW", "F = ma"]);
  });
});
