/**
 * Client for the local video search service on the model host
 * (scripts/video-pilot/service/search_service.py). EC2 never holds vectors or
 * model weights: it sends a short query plus an allow-list of revision IDs and
 * receives ranked window keys. Every failure degrades to "unavailable" so the
 * caller can fall back to FTS-only results.
 */

export type VectorHit = { revisionId: string; key: string; score: number };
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

function config() {
  const url = process.env.VIDEO_SEARCH_URL?.replace(/\/+$/, "");
  const token = process.env.VIDEO_SEARCH_TOKEN;
  return url && token ? { url, token } : null;
}

async function call<T>(
  path: string,
  init: { method: string; body?: unknown },
  timeoutMs: number,
): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  const cfg = config();
  if (!cfg) return { ok: false, reason: "not configured" };
  try {
    const res = await fetch(cfg.url + path, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok)
      return { ok: false, reason: data.error ?? `HTTP ${res.status}` };
    return { ok: true, data };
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
  const r = await call<{
    encoder: string;
    text: VectorHit[];
    media: VectorHit[];
    missing: string[];
    ms: number;
  }>("/search", { method: "POST", body: { query, revisionIds, k } }, 2500);
  if (!r.ok) return r;
  const allowed = new Set(revisionIds);
  // Never trust the remote side's filtering alone.
  const keep = (hits: VectorHit[]) =>
    (hits ?? []).filter((h) => allowed.has(h.revisionId));
  return {
    ok: true,
    encoder: r.data.encoder,
    text: keep(r.data.text),
    media: keep(r.data.media),
    missing: r.data.missing ?? [],
    ms: r.data.ms,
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
