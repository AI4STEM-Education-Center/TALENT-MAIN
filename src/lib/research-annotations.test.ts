import { describe, expect, it } from "vitest";
import {
  MAX_SELECTED_TAGS,
  hasNullByte,
  hasTagControlChars,
  isResearchAnnotationTargetType,
  isResearchTagColor,
  normalizeDescription,
  normalizeDescriptionSearch,
  normalizeTagColor,
  normalizeTagKey,
  normalizeTagName,
  parseTagIdList,
  RESEARCH_TAG_BADGE_CLASSES,
  RESEARCH_TAG_COLORS,
  sanitizeSearchQuery,
  usageKindToTargetType,
} from "./research-annotations";
import {
  buildAdminUsageHref,
  buildAdminUsageSearchParams,
} from "./admin-usage-params";
import {
  buildStudentDirectorySearchParams,
  describeStudentDirectoryFilters,
  parseStudentDirectoryParams,
} from "./student-timeline";

describe("research-annotations helpers", () => {
  it("normalizes tag names and keys consistently", () => {
    expect(normalizeTagName("  Follow   Up  ")).toBe("Follow Up");
    expect(normalizeTagKey("  École   Outlier ")).toBe("école outlier");
    expect(hasTagControlChars("ok tag")).toBe(false);
    expect(hasTagControlChars("bad\ntag")).toBe(true);
    expect(hasTagControlChars("bad\u0000tag")).toBe(true);
  });

  it("normalizes descriptions and sanitizes NUL bytes", () => {
    expect(normalizeDescription("  Line 1\nLine 2  ")).toBe("Line 1\nLine 2");
    expect(normalizeDescriptionSearch("  École Notes ")).toBe("école notes");
    expect(hasNullByte("clean\ntext")).toBe(false);
    expect(hasNullByte("bad\u0000text")).toBe(true);
    expect(sanitizeSearchQuery("  foo\u0000bar  ")).toBe("foobar");
  });

  it("maps every usage kind to its canonical annotation target type", () => {
    expect(usageKindToTargetType("results")).toBe("USAGE_QUIZ_ATTEMPT");
    expect(usageKindToTargetType("attempts")).toBe("USAGE_QUIZ_ATTEMPT");
    expect(usageKindToTargetType("practice")).toBe("USAGE_PRACTICE");
    expect(usageKindToTargetType("simulations")).toBe("USAGE_SIMULATION");
    expect(usageKindToTargetType("materials")).toBe("USAGE_MATERIAL");
    expect(isResearchAnnotationTargetType("STUDENT")).toBe(true);
    expect(isResearchAnnotationTargetType("UNKNOWN")).toBe(false);
  });

  it("validates colors and maps every palette entry to literal Tailwind classes", () => {
    for (const color of RESEARCH_TAG_COLORS) {
      expect(isResearchTagColor(color)).toBe(true);
      expect(normalizeTagColor(color)).toBe(color);
      expect(RESEARCH_TAG_BADGE_CLASSES[color]).toContain("border-");
    }
    expect(normalizeTagColor("magenta")).toBe("slate");
  });

  it("parses and deduplicates tagId lists in strict and non-strict modes", () => {
    expect(parseTagIdList(["t1,t2", "t2, t3"])).toEqual({
      ok: true,
      value: ["t1", "t2", "t3"],
    });
    const tooMany = Array.from(
      { length: MAX_SELECTED_TAGS + 1 },
      (_, i) => `t${i}`,
    );
    expect(parseTagIdList([tooMany.join(",")], { strict: true }).ok).toBe(
      false,
    );
    const nonStrict = parseTagIdList([tooMany.join(",")], { strict: false });
    expect(nonStrict.ok).toBe(true);
    if (nonStrict.ok) expect(nonStrict.value).toHaveLength(MAX_SELECTED_TAGS);
    expect(parseTagIdList(["x".repeat(65)], { strict: true }).ok).toBe(false);
  });

  it("builds /admin/usage URLs preserving tagId, tagMatch, and hasDescription", () => {
    const sp = buildAdminUsageSearchParams({
      kind: "simulations",
      q: "outlier",
      tagIds: ["t1", "t2"],
      tagMatch: "all",
      hasDescription: true,
      page: 2,
    });
    expect(sp.get("kind")).toBe("simulations");
    expect(sp.get("q")).toBe("outlier");
    expect(sp.get("tagId")).toBe("t1,t2");
    expect(sp.get("tagMatch")).toBe("all");
    expect(sp.get("hasDescription")).toBe("1");
    expect(sp.get("page")).toBe("2");
    expect(buildAdminUsageHref({ kind: "results", page: 1 })).toBe(
      "/admin/usage",
    );
  });

  it("round-trips student directory tag and description filter params", () => {
    const parsed = parseStudentDirectoryParams(
      {
        tagId: "t1,t2",
        tagMatch: "all",
        hasDescription: "1",
        q: "école",
      },
      { strict: true },
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.tagIds).toEqual(["t1", "t2"]);
    expect(parsed.value.tagMatch).toBe("all");
    expect(parsed.value.hasDescription).toBe(true);

    const qs = buildStudentDirectorySearchParams(parsed.value);
    expect(qs.get("tagId")).toBe("t1,t2");
    expect(qs.get("tagMatch")).toBe("all");
    expect(qs.get("hasDescription")).toBe("1");

    const summary = describeStudentDirectoryFilters(parsed.value, 3, {
      classNames: new Map(),
      quizNames: new Map(),
      tagNames: new Map([
        ["t1", "Outlier"],
        ["t2", "Interview"],
      ]),
    });
    expect(summary).toContain('tagged "Outlier" and "Interview"');
    expect(summary).toContain("have a research description");
  });
});
