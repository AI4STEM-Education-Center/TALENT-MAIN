import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { vectorSearch } from "./vector-client";

const request = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubEnv("VIDEO_SEARCH_URL", "http://model.invalid");
  vi.stubEnv("VIDEO_SEARCH_TOKEN", "test-only");
  vi.stubGlobal("fetch", request);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  request.mockReset();
});

it("rejects an HTTP error even when the body looks like a successful ranking", async () => {
  request.mockResolvedValue(
    Response.json(
      { encoder: "test", text: [], media: [], ms: 5 },
      { status: 503 },
    ),
  );
  expect(await vectorSearch("force", ["a"])).toEqual({
    ok: false,
    reason: "HTTP 503",
  });
});

it("lets the caller fall back to words when a ranking has malformed hits", async () => {
  request.mockResolvedValue(
    Response.json({ encoder: "test", text: [null], media: [], ms: 5 }),
  );
  expect(await vectorSearch("force", ["a"])).toEqual({
    ok: false,
    reason: "Invalid search response",
  });
});

it("filters both rankings and missing indexes to authorized revisions", async () => {
  const a = { revisionId: "a", key: "window", score: 0.9 };
  const hits = [a, { ...a, revisionId: "b" }];
  request.mockResolvedValue(
    Response.json({
      encoder: "test",
      text: hits,
      media: hits,
      missing: ["b", "c"],
      ms: 5,
    }),
  );
  expect(await vectorSearch("force", ["a", "c"])).toMatchObject({
    ok: true,
    text: [a],
    media: [a],
    missing: ["c"],
  });
});
