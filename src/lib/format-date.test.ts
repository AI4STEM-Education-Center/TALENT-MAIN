import { describe, expect, it } from "vitest";
import { formatTimestamp, localTimeZoneLabel } from "./format-date";

const INSTANT = "2026-12-04T14:05:00Z";

describe("formatTimestamp", () => {
  it("labels clock times with the short zone name", () => {
    expect(formatTimestamp(INSTANT, "dateTime", "America/New_York")).toBe(
      "12/4/2026, 9:05 AM EST",
    );
    expect(formatTimestamp(INSTANT, "time", "America/Los_Angeles")).toBe(
      "6:05 AM PST",
    );
    expect(formatTimestamp(INSTANT, "dateTimeMedium", "UTC")).toBe(
      "Dec 4, 2026, 2:05 PM UTC",
    );
  });

  it("follows DST in the target zone", () => {
    expect(
      formatTimestamp("2026-07-04T14:05:00Z", "time", "America/New_York"),
    ).toBe("10:05 AM EDT");
  });

  it("leaves date-only presets unlabelled but zone-correct", () => {
    // 02:00 UTC on Dec 5 is still Dec 4 in New York.
    expect(
      formatTimestamp("2026-12-05T02:00:00Z", "date", "America/New_York"),
    ).toBe("12/4/2026");
  });

  it("uses the runtime zone when none is given", () => {
    const label = localTimeZoneLabel(INSTANT);
    expect(formatTimestamp(INSTANT, "time")).toMatch(
      new RegExp(`${label.replace(/[+]/g, "\\+")}$`),
    );
  });

  it("labels dateStyle/timeStyle output too", () => {
    expect(
      formatTimestamp(
        INSTANT,
        { dateStyle: "short", timeStyle: "short" },
        "America/New_York",
      ),
    ).toBe("12/4/26, 9:05 AM EST");
    expect(
      formatTimestamp(INSTANT, { dateStyle: "medium" }, "America/New_York"),
    ).toBe("Dec 4, 2026");
  });

  it("returns an empty string for an invalid value", () => {
    expect(formatTimestamp("not a date")).toBe("");
  });
});
