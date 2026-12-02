import { describe, expect, it } from "vitest";
import { formatDate, formatDateTime } from "./format-date";

describe("format-date", () => {
  it("formats UTC timestamps in America/New_York instead of UTC", () => {
    // 2026-12-02T02:26:21Z is 12/1/2026, 9:26:21 PM EST (UTC-5)
    const utc = new Date("2026-12-02T02:26:21Z");
    expect(formatDateTime(utc)).toBe("12/1/2026, 9:26:21 PM");
    expect(formatDate(utc)).toBe("12/1/2026");
  });

  it("merges custom Intl options while preserving America/New_York timezone", () => {
    const utc = new Date("2026-12-02T02:26:21Z");
    expect(
      formatDate(utc, { month: "short", day: "numeric", year: "numeric" }),
    ).toBe("Dec 1, 2026");
  });
});
