import { prisma } from "@/lib/prisma";
import {
  MAX_CANDIDATES,
  PER_PATH_TOP_K,
  RANKING_VERSION,
  contextKey,
  distinctStarts,
  parseJsonArray,
  reciprocalRankFusion,
  resolvePlayback,
  type ClipBounds,
} from "./core";
import type { VideoScope } from "./access";
import { ensureIndexed, ftsSearch, matchedTerms } from "./fts";
import { vectorSearch } from "./vector-client";
import { ensureVectorsStaged } from "./staging";
import { checkSupport, rerankCandidates, sanitizeQuery } from "./rerank";

/**
 * The one search path for YouTube lessons, shared by the teacher studio, the
 * student library and recommendation refreshes.
 *
 *   1. scope        caller resolves allowed revisions (src/lib/video/access.ts)
 *   2. retrieve     FTS5 BM25 here + Tencent text and media cosine on the model
 *                   host, each filtered to the allow-list before top-k
 *   3. fuse         RRF sum(1/(10+rank)) over each path's top ten
 *   4. diversify    drop same-video starts < 20 s apart, keep five
 *   5. rerank       local Qwen4 orders the five by approved text
 *   6. verify       Qwen4 support check on the top candidate
 *   7. resolve      window ± 10 s, ≤ 40 s, clamped, exclusions respected;
 *                   approved manual clips and class pins win
 *
 * Any remote failure degrades to the remaining paths and is reported in
 * `diagnostics`; nothing here throws for a model-host outage.
 */

export type SearchSurface = "teacher" | "study";

export type CandidateCue = {
  id: string;
  startMs: number;
  endMs: number;
  description: string;
};

export type VideoCandidate = {
  segmentId: string;
  revisionId: string;
  materialId: string;
  youtubeId: string;
  title: string;
  dataOrigin: string;
  window: ClipBounds;
  playback: ClipBounds;
  durationMs: number;
  fusedScore: number;
  ranks: { lexical?: number; text?: number; media?: number };
  fusedPosition: number;
  rerankPosition: number | null;
  matchedTerms: string[];
  snippet: string;
  viaTeacherNote: boolean;
  cues: CandidateCue[];
  pinned: boolean;
  /** An approved manual clip overlapping the window, used for playback. */
  clip: { id: string; title: string; explanation: string } | null;
  support:
    | { status: "supported"; evidence: string }
    | { status: "unsupported" }
    | { status: "unknown"; reason: string }
    | null;
};

export type PathStatus = {
  status: "ok" | "unavailable" | "skipped";
  detail?: string;
  ms?: number;
};

export type SearchResult = {
  query: string;
  context: string | null;
  candidates: VideoCandidate[];
  dismissedCount: number;
  noMatchReason: string | null;
  diagnostics: {
    lexical: PathStatus;
    text: PathStatus;
    media: PathStatus;
    rerank: PathStatus;
    support: PathStatus;
    encoder: string | null;
    totalMs: number;
    rankingVersion: string;
    revisions: number;
  };
};

export async function searchVideoClips(input: {
  scope: VideoScope;
  query: string;
  /** Concept or teaching goal; pins/dismissals are keyed by it. */
  context?: string | null;
  surface: SearchSurface;
  /** Skip the model calls (fast typeahead, tests). */
  skipModels?: boolean;
}): Promise<SearchResult> {
  const t0 = Date.now();
  const { scope, surface } = input;
  const studentOriginated = scope.audience === "STUDENT";
  const query = studentOriginated
    ? sanitizeQuery(input.query)
    : input.query.trim().slice(0, 500);
  const context = input.context?.trim() || null;
  const retrievalText = context ? `${context}. ${query}` : query;
  const revisions = scope.revisions;
  const byRevision = new Map(revisions.map((r) => [r.revisionId, r]));
  const revisionIds = revisions.map((r) => r.revisionId);

  const diagnostics: SearchResult["diagnostics"] = {
    lexical: { status: "skipped" },
    text: { status: "skipped" },
    media: { status: "skipped" },
    rerank: { status: "skipped" },
    support: { status: "skipped" },
    encoder: null,
    totalMs: 0,
    rankingVersion: RANKING_VERSION,
    revisions: revisionIds.length,
  };
  const empty = (reason: string): SearchResult => ({
    query,
    context,
    candidates: [],
    dismissedCount: 0,
    noMatchReason: reason,
    diagnostics: { ...diagnostics, totalMs: Date.now() - t0 },
  });
  if (!query && !context) return empty("Type a concept or teaching goal.");
  if (revisionIds.length === 0)
    return empty("No searchable videos are available in this class yet.");

  // ── 2. Retrieve (lexical locally, vectors remotely) in parallel ──────────
  const lexT = Date.now();
  await ensureIndexed(
    revisions.map((r) => ({
      revisionId: r.revisionId,
      indexVersion: r.indexVersion,
    })),
  );
  const lexical = ftsSearch(retrievalText, {
    revisionIds,
    classId: scope.classId,
    audience: scope.audience,
    limit: PER_PATH_TOP_K,
  });
  diagnostics.lexical = { status: "ok", ms: Date.now() - lexT };

  let vec = await vectorSearch(retrievalText, revisionIds, PER_PATH_TOP_K);
  if (vec.ok && vec.missing.length > 0) {
    // A revision the model host has not seen yet (fresh restore, new publish).
    const staged = await ensureVectorsStaged(vec.missing);
    if (staged > 0)
      vec = await vectorSearch(retrievalText, revisionIds, PER_PATH_TOP_K);
  }

  // Map vector keys (segment ids) back through Prisma — never trust remote ids.
  let textIds: string[] = [];
  let mediaIds: string[] = [];
  if (vec.ok) {
    diagnostics.encoder = vec.encoder;
    const enc = vec.encoder;
    const encoderReady = enc === "wemm" || enc === "frozen-benchmark";
    textIds = vec.text.map((h) => h.key);
    mediaIds = vec.media.map((h) => h.key);
    const detail = encoderReady
      ? enc === "frozen-benchmark"
        ? "frozen benchmark query vector"
        : undefined
      : `query encoder ${enc}`;
    diagnostics.text = {
      status: encoderReady ? "ok" : "unavailable",
      detail,
      ms: vec.ms,
    };
    diagnostics.media = {
      status: encoderReady && mediaIds.length ? "ok" : "unavailable",
      detail: encoderReady
        ? mediaIds.length
          ? detail
          : "no audiovisual vectors for these revisions"
        : detail,
      ms: vec.ms,
    };
  } else {
    diagnostics.text = { status: "unavailable", detail: vec.reason };
    diagnostics.media = { status: "unavailable", detail: vec.reason };
  }

  const fused = reciprocalRankFusion([
    { name: "lexical", ids: lexical.map((h) => h.segmentId) },
    { name: "text", ids: textIds },
    { name: "media", ids: mediaIds },
  ]);
  if (fused.length === 0)
    return empty(
      "Nothing in these lessons matches those words. Try a concept name, an object on screen, or a phrase the presenter says.",
    );

  const segments = await prisma.videoSegment.findMany({
    where: {
      id: { in: fused.map((f) => f.id) },
      revisionId: { in: revisionIds },
    },
    select: {
      id: true,
      revisionId: true,
      startMs: true,
      endMs: true,
      body: true,
    },
  });
  const segById = new Map(segments.map((s) => [s.id, s]));
  const lexById = new Map(lexical.map((h) => [h.segmentId, h]));

  // ── Class decisions and exclusions ───────────────────────────────────────
  const key = context ? contextKey(context) : contextKey(query);
  const [decisions, exclusions] = await Promise.all([
    prisma.videoSuggestion.findMany({
      where: {
        classId: scope.classId,
        contextKey: key,
        revisionId: { in: revisionIds },
      },
      select: { revisionId: true, startMs: true, endMs: true, decision: true },
    }),
    prisma.videoAnnotation.findMany({
      where: {
        revisionId: { in: revisionIds },
        kind: "EXCLUDE",
        status: "APPROVED",
        OR: [{ classId: null }, { classId: scope.classId }],
      },
      select: { revisionId: true, startMs: true, endMs: true },
    }),
  ]);
  const dismissed = decisions.filter((d) => d.decision === "DISMISSED");
  const pinned = decisions.filter((d) => d.decision === "PINNED");
  const isDismissed = (revisionId: string, w: ClipBounds) =>
    dismissed.some(
      (d) =>
        d.revisionId === revisionId &&
        d.startMs < w.endMs &&
        w.startMs < d.endMs &&
        Math.abs(d.startMs - w.startMs) < 20_000,
    );

  type Draft = Omit<
    VideoCandidate,
    "cues" | "clip" | "support" | "pinned" | "rerankPosition"
  > & {
    body: string;
    startMs: number;
  };
  const drafts: Draft[] = [];
  let dismissedCount = 0;
  fused.forEach((f, i) => {
    const seg = segById.get(f.id);
    const rev = seg && byRevision.get(seg.revisionId);
    if (!seg || !rev) return;
    const window = { startMs: seg.startMs, endMs: seg.endMs };
    if (isDismissed(rev.revisionId, window)) {
      dismissedCount++;
      return;
    }
    const playback = resolvePlayback(
      window,
      rev.durationMs,
      exclusions.filter((e) => e.revisionId === rev.revisionId),
    );
    if (!playback) return; // excluded by staff
    const lex = lexById.get(f.id);
    drafts.push({
      segmentId: seg.id,
      revisionId: rev.revisionId,
      materialId: rev.materialId,
      youtubeId: rev.youtubeId,
      title: rev.title,
      dataOrigin: rev.dataOrigin,
      window,
      playback,
      durationMs: rev.durationMs,
      fusedScore: Number(f.score.toFixed(5)),
      ranks: f.ranks as VideoCandidate["ranks"],
      fusedPosition: i + 1,
      matchedTerms: lex ? matchedTerms(lex.snippet) : [],
      snippet: lex?.snippet ?? "",
      viaTeacherNote: lex?.viaNote ?? false,
      body: seg.body,
      startMs: seg.startMs,
    });
  });

  let shortlist = distinctStarts(drafts, MAX_CANDIDATES);

  // ── 5. Rerank ────────────────────────────────────────────────────────────
  let rerankOrder: number[] | null = null;
  if (input.skipModels) {
    diagnostics.rerank = { status: "skipped", detail: "fast mode" };
  } else {
    const r = await rerankCandidates(
      retrievalText,
      shortlist.map((d) => d.body),
      { studentOriginated },
    );
    if (r.status === "ok") {
      rerankOrder = r.order;
      diagnostics.rerank = { status: "ok", detail: r.model, ms: r.ms };
    } else {
      diagnostics.rerank = {
        status: r.status === "failed" ? "unavailable" : "skipped",
        detail: r.reason,
        ms: r.ms,
      };
    }
  }
  const reranked = rerankOrder
    ? rerankOrder.map((i) => shortlist[i])
    : shortlist;
  shortlist = reranked;

  // Pins for this class and context go first, in pin order.
  const pinnedFirst = [...shortlist].sort((a, b) => {
    const pa = pinned.some(
      (p) =>
        p.revisionId === a.revisionId &&
        Math.abs(p.startMs - a.playback.startMs) < 20_000,
    );
    const pb = pinned.some(
      (p) =>
        p.revisionId === b.revisionId &&
        Math.abs(p.startMs - b.playback.startMs) < 20_000,
    );
    return Number(pb) - Number(pa);
  });

  // ── 7. Resolve cues and manual clips ─────────────────────────────────────
  const [cues, clips] = await Promise.all([
    prisma.videoCue.findMany({
      where: {
        revisionId: { in: [...new Set(pinnedFirst.map((d) => d.revisionId))] },
      },
      select: {
        id: true,
        revisionId: true,
        startMs: true,
        endMs: true,
        description: true,
      },
      orderBy: { startMs: "asc" },
    }),
    prisma.videoClip.findMany({
      where: {
        revisionId: { in: [...new Set(pinnedFirst.map((d) => d.revisionId))] },
        status: "APPROVED",
        OR: [{ classId: null }, { classId: scope.classId }],
      },
      select: {
        id: true,
        revisionId: true,
        title: true,
        explanation: true,
        startMs: true,
        endMs: true,
      },
    }),
  ]);

  const candidates: VideoCandidate[] = pinnedFirst.map((d) => {
    const { body: _body, startMs: _start, ...rest } = d;
    void _body;
    void _start;
    const clip = clips.find(
      (c) =>
        c.revisionId === d.revisionId &&
        c.startMs <= d.window.startMs + 5000 &&
        c.endMs >= d.window.endMs - 5000,
    );
    return {
      ...rest,
      // Approved manual bounds win over the automatic window.
      playback: clip
        ? { startMs: clip.startMs, endMs: clip.endMs }
        : d.playback,
      rerankPosition: rerankOrder ? reranked.indexOf(d) + 1 : null,
      pinned: pinned.some(
        (p) =>
          p.revisionId === d.revisionId &&
          Math.abs(p.startMs - d.playback.startMs) < 20_000,
      ),
      clip: clip
        ? { id: clip.id, title: clip.title, explanation: clip.explanation }
        : null,
      cues: cues
        .filter(
          (c) =>
            c.revisionId === d.revisionId &&
            c.startMs < d.window.endMs &&
            d.window.startMs < c.endMs,
        )
        .map((c) => ({
          id: c.id,
          startMs: c.startMs,
          endMs: c.endMs,
          description: c.description,
        })),
      support: null,
    };
  });

  // ── 6. Verify the top candidate ──────────────────────────────────────────
  if (!input.skipModels && candidates.length > 0) {
    const top = candidates[0];
    const body = drafts.find((d) => d.segmentId === top.segmentId)?.body ?? "";
    const s = await checkSupport(retrievalText, body, { studentOriginated });
    top.support =
      s.status === "supported"
        ? { status: "supported", evidence: s.evidence }
        : s.status === "unsupported"
          ? { status: "unsupported" }
          : { status: "unknown", reason: s.reason };
    diagnostics.support = {
      status: s.status === "unknown" ? "unavailable" : "ok",
      detail: s.status === "unknown" ? s.reason : s.status,
      ms: s.ms,
    };
  }

  diagnostics.totalMs = Date.now() - t0;
  return {
    query,
    context,
    candidates,
    dismissedCount,
    noMatchReason: null,
    diagnostics,
  };
}

/**
 * The single card a student may be offered. Requires a candidate that the
 * support check confirmed, or a class pin, or an approved manual clip. With no
 * qualifying evidence there is no card: the study flow continues without one.
 */
export function pickStudentCard(result: SearchResult): VideoCandidate | null {
  const top = result.candidates[0];
  if (!top) return null;
  if (top.pinned || top.clip) return top;
  if (top.support?.status === "supported") return top;
  return null;
}

export { parseJsonArray };
