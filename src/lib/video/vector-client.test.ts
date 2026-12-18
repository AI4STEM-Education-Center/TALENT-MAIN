import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveProvider } from "@/lib/ai-provider";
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

vi.mock("@/lib/ai-provider", () => ({ resolveProvider: vi.fn() }));

const provider = {
  providerType: "local",
  baseUrl: "https://models.invalid/vectors/",
  apiKey: "dedicated",
  model: "tencent/WeMM-Embedding-Omni-0.9B",
};
it("uses the admin's authenticated index service when there is no environment override", async () => {
  vi.stubEnv("VIDEO_SEARCH_URL", undefined);
  vi.stubEnv("VIDEO_SEARCH_TOKEN", undefined);
  vi.mocked(resolveProvider).mockResolvedValue(provider as never);
  request.mockResolvedValue(
    Response.json({ encoder: "wemm", text: [], media: [], ms: 2 }),
  );
  expect(await vectorSearch("wheel", ["r"])).toMatchObject({
    ok: true,
    encoder: "wemm",
  });
  expect(resolveProvider).toHaveBeenCalledWith("video_search");
  expect(request).toHaveBeenCalledWith(
    "https://models.invalid/vectors/search",
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer dedicated" }),
      redirect: "error",
    }),
  );
});
it.each([
  { providerType: "openai" },
  { apiKey: null },
  { baseUrl: "http://models.invalid" },
  { model: "chat" },
])(
  "does not send video data to an unsuitable provider %j",
  async (override) => {
    vi.stubEnv("VIDEO_SEARCH_URL", undefined);
    vi.stubEnv("VIDEO_SEARCH_TOKEN", undefined);
    vi.mocked(resolveProvider).mockResolvedValue({
      ...provider,
      ...override,
    } as never);
    expect(await vectorSearch("wheel", ["r"])).toMatchObject({ ok: false });
    expect(request).not.toHaveBeenCalled();
  },
);
