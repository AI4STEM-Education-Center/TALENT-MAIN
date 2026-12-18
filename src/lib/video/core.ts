/**
 * Pure helpers for YouTube learning materials: URL parsing, time formatting,
 * clip-bound validation and resolution, lexical term extraction and reciprocal
 * rank fusion. No database or network access here, so every rule the search
 * and playback paths depend on is unit-testable in isolation.
 *
 * The numeric choices mirror the measured pilot (see
 * scripts/video-pilot/benchmark/platform/README.md): 20 s windows every 10 s,
 * RRF score sum(1 / (10 + rank)) with one-based ranks over the top ten of each
 * path, same-video starts at least 20 s apart, up to five candidates, and
 * playback of the window plus ten seconds either side (max 40 s).
 */

export const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

export const RRF_K = 10;
export const PER_PATH_TOP_K = 10;
export const MIN_START_GAP_MS = 20_000;
export const MAX_CANDIDATES = 5;
export const CONTEXT_PAD_MS = 10_000;
export const MAX_AUTO_CLIP_MS = 40_000;
export const MIN_CLIP_MS = 1_000;
export const MAX_CLIP_MS = 15 * 60_000;
export const RANKING_VERSION = "hybrid-rrf10+qwen4-v1";

/**
 * Parse a supported YouTube URL (or bare 11-character ID) into a validated
 * video ID. Rejects playlists-only links, live pages, channels, arbitrary hosts
 * and iframe HTML: the server never fetches a URL the teacher typed.
 */
export function parseYouTubeId(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > 500 || /[<>"'\s]/.test(raw)) return null;
  if (YOUTUBE_ID.test(raw)) return raw;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") {
    id = url.pathname.split("/")[1] ?? null;
  } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "v")
      id = parts[1] ?? null;
    else if (parts[0] === "live") return null;
  } else {
    return null;
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/** Parse "t=1m30s" / "t=90" / "start=90" style offsets into ms, else null. */
export function parseYouTubeStartMs(input: string): number | null {
  let url: URL;
  try {
    url = new URL(
      /^https?:\/\//i.test(input.trim())
        ? input.trim()
        : `https://${input.trim()}`,
    );
  } catch {
    return null;
  }
  const t = url.searchParams.get("t") ?? url.searchParams.get("start");
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return (
    (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) *
    1000
  );
}

/** 83_000 -> "1:23", 3_723_000 -> "1:02:03". Floors to whole seconds. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "1:23", "01:02:03", "83" or "83.5" -> ms. Null when unparseable. */
export function parseTimestamp(text: string): number | null {
  const t = text.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 1000);
  const parts = t.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p, i) => (i === 0 ? /^\d+$/ : /^\d{1,2}(\.\d+)?$/).test(p)))
    return null;
  const nums = parts.map(Number);
  const [h, m, s] = nums.length === 3 ? nums : [0, nums[0], nums[1]];
  if (m >= 60 && nums.length === 3) return null;
  if (s >= 60) return null;
  return Math.round((h * 3600 + m * 60 + s) * 1000);
}

export type ClipBounds = { startMs: number; endMs: number };

/**
 * Validate a clip range against the source duration. Inclusive start,
 * exclusive end, integer ms, at least one second, at most fifteen minutes.
 */
export function validateClipBounds(
  bounds: { startMs: unknown; endMs: unknown },
  durationMs: number,
): { ok: true; value: ClipBounds } | { ok: false; error: string } {
  const { startMs, endMs } = bounds;
  if (
    typeof startMs !== "number" ||
    typeof endMs !== "number" ||
    !Number.isInteger(startMs) ||
    !Number.isInteger(endMs)
  )
    return { ok: false, error: "Start and end must be whole milliseconds." };
  if (startMs < 0) return { ok: false, error: "Start is before the video." };
  if (endMs > durationMs)
    return { ok: false, error: "End is after the video ends." };
  if (endMs - startMs < MIN_CLIP_MS)
    return { ok: false, error: "A clip must be at least one second long." };
  if (endMs - startMs > MAX_CLIP_MS)
    return { ok: false, error: "A clip can be at most fifteen minutes." };
  return { ok: true, value: { startMs, endMs } };
}

/**
 * Resolve a playable range around a retrieved window: pad each side by ten
 * seconds, cap at 40 s around the window centre, and clamp to the source.
 * Exclusions (teacher-marked misleading sections) trim the range; when an
 * exclusion swallows the window itself the result is null.
 */
export function resolvePlayback(
  window: ClipBounds,
  durationMs: number,
  exclusions: ClipBounds[] = [],
  opts: { padMs?: number; maxMs?: number } = {},
): ClipBounds | null {
  const pad = opts.padMs ?? CONTEXT_PAD_MS;
  const max = opts.maxMs ?? MAX_AUTO_CLIP_MS;
  let start = Math.max(0, window.startMs - pad);
  let end = Math.min(durationMs, window.endMs + pad);
  if (end - start > max) {
    const centre = (window.startMs + window.endMs) / 2;
    start = Math.max(0, Math.round(centre - max / 2));
    end = Math.min(durationMs, start + max);
    start = Math.max(0, end - max);
  }
  for (const ex of exclusions) {
    if (ex.endMs <= start || ex.startMs >= end) continue;
    const coversWindow =
      ex.startMs <= window.startMs && ex.endMs >= window.endMs;
    if (coversWindow) return null;
    if (ex.startMs <= start) start = Math.max(start, ex.endMs);
    else if (ex.endMs >= end) end = Math.min(end, ex.startMs);
    else if (ex.startMs >= window.endMs) end = ex.startMs;
    else if (ex.endMs <= window.startMs) start = ex.endMs;
    else return null; // exclusion sits inside the evidence window
  }
  return end - start >= MIN_CLIP_MS ? { startMs: start, endMs: end } : null;
}

export function overlaps(a: ClipBounds, b: ClipBounds): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

export function contains(outer: ClipBounds, inner: ClipBounds): boolean {
  return outer.startMs <= inner.startMs && outer.endMs >= inner.endMs;
}

const STOP_WORDS = new Set(
  `a an and are as at be before between by can did do does each for from give given
had has have he her him his how i in into is it its of on or s she that the their them
they this to two was what when where which while who why with would you your`.split(
    /\s+/,
  ),
);

/** Lowercased distinct content words, sorted — the pilot's lexical query. */
export function lexicalTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words)].filter((w) => !STOP_WORDS.has(w)).sort();
}

/** An FTS5 MATCH expression OR-ing quoted terms, or null when nothing remains. */
export function ftsMatchExpression(query: string): string | null {
  const terms = lexicalTerms(query).slice(0, 32);
  return terms.length ? terms.map((t) => `"${t}"`).join(" OR ") : null;
}

export type RankedPath = { name: string; ids: string[] };

/**
 * Reciprocal rank fusion over the first PER_PATH_TOP_K of each path. Ties are
 * broken by the best single-path rank, then by id, so results are stable.
 */
export function reciprocalRankFusion(
  paths: RankedPath[],
  k = RRF_K,
  topK = PER_PATH_TOP_K,
): { id: string; score: number; ranks: Record<string, number> }[] {
  const acc = new Map<
    string,
    { score: number; ranks: Record<string, number>; best: number }
  >();
  for (const path of paths) {
    path.ids.slice(0, topK).forEach((id, i) => {
      const rank = i + 1;
      const e = acc.get(id) ?? { score: 0, ranks: {}, best: Infinity };
      if (e.ranks[path.name] !== undefined) return;
      e.score += 1 / (k + rank);
      e.ranks[path.name] = rank;
      e.best = Math.min(e.best, rank);
      acc.set(id, e);
    });
  }
  return [...acc.entries()]
    .sort(
      ([ia, a], [ib, b]) =>
        b.score - a.score ||
        a.best - b.best ||
        (ia < ib ? -1 : ia > ib ? 1 : 0),
    )
    .map(([id, e]) => ({ id, score: e.score, ranks: e.ranks }));
}

/**
 * Keep items in order, skipping any whose start is within `gapMs` of an
 * already-kept item from the same video (revision).
 */
export function distinctStarts<
  T extends { revisionId: string; startMs: number },
>(items: T[], n = MAX_CANDIDATES, gapMs = MIN_START_GAP_MS): T[] {
  const keep: T[] = [];
  for (const item of items) {
    if (
      keep.some(
        (k) =>
          k.revisionId === item.revisionId &&
          Math.abs(k.startMs - item.startMs) < gapMs,
      )
    )
      continue;
    keep.push(item);
    if (keep.length === n) break;
  }
  return keep;
}

/**
 * Parse a model's ranking reply. Accepts the first JSON array of integers
 * (1-based candidate numbers). Returns zero-based indices only when they form
 * a valid duplicate-free subset of 1..n; anything else is null so callers fall
 * back to the fused order rather than trusting invented numbers.
 */
export function parseRankingReply(text: string, n: number): number[] | null {
  const m = /\[[\s\d,]*\]/.exec(text);
  if (!m) return null;
  let ids: unknown;
  try {
    ids = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!Array.isArray(ids) || ids.length === 0) return null;
  if (!ids.every((x) => Number.isInteger(x) && x >= 1 && x <= n)) return null;
  if (new Set(ids).size !== ids.length) return null;
  const order = (ids as number[]).map((x) => x - 1);
  // Complete a partial permutation with the unranked remainder, in fused order.
  for (let i = 0; i < n; i++) if (!order.includes(i)) order.push(i);
  return order;
}

/** Normalised context key for pins/dismissals: "Angular momentum " -> "angular momentum". */
export function contextKey(context: string): string {
  return context.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Pull "quoted on-screen text" out of literal visual observations. */
export function extractOnScreenText(visual: string): string[] {
  const found = new Set<string>();
  for (const m of visual.matchAll(/"([^"\n]{1,120})"|“([^”\n]{1,120})”/g)) {
    const text = (m[1] ?? m[2]).trim();
    if (text) found.add(text);
  }
  return [...found].slice(0, 20);
}

/** Safe JSON array parse for the String-encoded JSON columns. */
export function parseJsonArray<T = string>(
  raw: string | null | undefined,
): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** Embed URL params for a bounded clip (absolute seconds). No learner data. */
export function youtubeWatchUrl(youtubeId: string, startMs = 0): string {
  const t = Math.floor(startMs / 1000);
  return `https://www.youtube.com/watch?v=${youtubeId}${t ? `&t=${t}s` : ""}`;
}
