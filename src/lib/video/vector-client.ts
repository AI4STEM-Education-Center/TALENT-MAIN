/**
 * Client for the local video search service on the model host
 * (scripts/video-pilot/service/search_service.py). EC2 never holds vectors or
 * model weights: it sends a short query plus an allow-list of revision IDs and
 * receives ranked window keys. Every failure degrades to "unavailable" so the
 * caller can fall back to FTS-only results.
 */

import { z } from "zod";
import { resolveProvider } from "@/lib/ai-provider";
import { isVideoSearchProvider } from "./search-provider";

const hit = z.object({
  revisionId: z.string(),
  key: z.string(),
  score: z.number(),
});
const ranking = z.object({
  encoder: z.string(),
  text: z.array(hit),
  media: z.array(hit),
  missing: z.array(z.string()).default([]),
  ms: z.number(),
});
export type VectorHit = z.infer<typeof hit>;
export type VectorResult =
  | {
      ok: true;
      encoder: string;
      text: VectorHit[];
      media: VectorHit[];
      missing: string[];
      ms: number;
    }
  | { ok: false; reason: string };

async function config() {
  const url = process.env.VIDEO_SEARCH_URL?.replace(/\/+$/, "");
  const token = process.env.VIDEO_SEARCH_TOKEN;
  // Keep deployment overrides atomic. A half-configured override must never
  // send one service's credential to another provider.
  if (url || token) return url && token ? { url, token } : null;
  const assigned = await resolveProvider("video_search");
  if (!assigned || !isVideoSearchProvider(assigned, assigned.model))
    return null;
  return { url: assigned.baseUrl.replace(/\/+$/, ""), token: assigned.apiKey };
}

async function call<T>(
  path: string,
  init: { method: string; body?: unknown },
  timeoutMs: number,
): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  try {
    const cfg = await config();
    if (!cfg) return { ok: false, reason: "not configured" };
    const res = await fetch(cfg.url + path, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const data = await res.json();
    if (!data || typeof data !== "object")
      return { ok: false, reason: "Invalid search response" };
    return { ok: true, data: data as T };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return {
      ok: false,
      reason: name === "TimeoutError" ? "timed out" : "unreachable",
    };
  }
}

export async function vectorHealth() {
  return call<{
    env: string;
    encoder: string;
    revisions: number;
    frozenQueries: number;
  }>("/health", { method: "GET" }, 1500);
}

export async function vectorSearch(
  query: string,
  revisionIds: string[],
  k = 10,
): Promise<VectorResult> {
  if (revisionIds.length === 0)
    return {
      ok: true,
      encoder: "n/a",
      text: [],
      media: [],
      missing: [],
      ms: 0,
    };
  const r = await call<unknown>(
    "/search",
    { method: "POST", body: { query, revisionIds, k } },
    2500,
  );
  if (!r.ok) return r;
  const parsed = ranking.safeParse(r.data);
  if (!parsed.success) return { ok: false, reason: "Invalid search response" };
  const allowed = new Set(revisionIds);
  // Never trust the remote side's filtering alone.
  const keep = (h: VectorHit) => allowed.has(h.revisionId);
  const { text, media, missing, encoder, ms } = parsed.data;
  return {
    ok: true,
    encoder,
    text: text.filter(keep),
    media: media.filter(keep),
    missing: missing.filter((id) => allowed.has(id)),
    ms,
  };
}

export type StageWindow = { key: string; startMs: number; body: string };

export async function stageRevisionVectors(input: {
  revisionId: string;
  source: "pilot" | "text";
  youtubeId: string;
  windows: StageWindow[];
}) {
  return call<{ staged: number; media: number }>(
    "/revisions/stage",
    { method: "POST", body: input },
    60_000,
  );
}

export async function removeRevisionVectors(revisionId: string) {
  return call<{ removed: string }>(
    `/revisions/${encodeURIComponent(revisionId)}`,
    { method: "DELETE" },
    5000,
  );
}
