import { prisma } from "@/lib/prisma";
import { stageRevisionVectors } from "./vector-client";

/**
 * Push a revision's searchable windows to the model host's vector index.
 * Pilot revisions (fingerprint "pilot:<youtubeId>") reuse the measured
 * December vectors and re-embed only windows whose text a teacher corrected.
 * Other revisions embed text only — no audiovisual vector is ever invented.
 * Returns the number of revisions staged; failures are logged and skipped.
 */
export async function ensureVectorsStaged(
  revisionIds: string[],
): Promise<number> {
  let staged = 0;
  for (const revisionId of revisionIds) {
    const ok = await stageRevision(revisionId);
    if (ok) staged++;
  }
  return staged;
}

export async function stageRevision(revisionId: string): Promise<boolean> {
  const revision = await prisma.videoRevision.findUnique({
    where: { id: revisionId },
    select: {
      youtubeId: true,
      fingerprint: true,
      segments: {
        select: { id: true, startMs: true, body: true },
        orderBy: { ordinal: "asc" },
      },
    },
  });
  if (!revision || revision.segments.length === 0) return false;
  const isPilot = revision.fingerprint?.startsWith("pilot:") ?? false;
  const result = await stageRevisionVectors({
    revisionId,
    source: isPilot ? "pilot" : "text",
    youtubeId: revision.youtubeId,
    windows: revision.segments.map((s) => ({
      key: s.id,
      startMs: s.startMs,
      body: s.body,
    })),
  });
  if (!result.ok) {
    console.warn(`[video] staging ${revisionId} failed: ${result.reason}`);
    return false;
  }
  await prisma.videoSegment.updateMany({
    where: { revisionId },
    data: { vectorKey: null },
  });
  // vectorKey == segment id once staged (kept explicit for audits).
  for (const s of revision.segments) {
    await prisma.videoSegment.update({
      where: { id: s.id },
      data: { vectorKey: s.id },
    });
  }
  return true;
}
