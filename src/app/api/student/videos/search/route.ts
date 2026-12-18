import { studentScope } from "@/lib/video/access";
import { searchVideoClips, pickStudentCard } from "@/lib/video/search";
import { json, rateLimited, readJson } from "@/lib/video/http";
import { sessionStudentId, studentEvidence } from "@/lib/video/student";

export const runtime = "nodejs";

/**
 * "Find the moment" for a student inside one enrolled class. Returns at most
 * ONE card, and only when the evidence qualifies (teacher pin, approved clip,
 * or a passed support check). Otherwise { card: null } with a gentle reason.
 * The free-text query is sanitized and only ever sent to a LOCAL model; it is
 * not logged or cached.
 */
export async function POST(req: Request) {
  const studentId = await sessionStudentId();
  if (!studentId) return json({ error: "Not found" }, 404);
  if (rateLimited(`student-search:${studentId}`, 15))
    return json({ error: "Too many searches. Try again in a minute." }, 429);
  let body: { classId?: unknown; query?: unknown };
  try {
    body = await readJson(req);
  } catch {
    return json({ error: "Malformed request." }, 400);
  }
  const classId = typeof body.classId === "string" ? body.classId : "";
  const query = typeof body.query === "string" ? body.query.slice(0, 300) : "";
  if (!query.trim())
    return json({ error: "Ask about a moment in a lesson." }, 400);
  const scope = await studentScope(studentId, classId);
  if (!scope) return json({ error: "Not found" }, 404);
  const result = await searchVideoClips({ scope, query, surface: "study" });
  const card = pickStudentCard(result);
  if (!card)
    return json({
      card: null,
      reason:
        result.candidates.length === 0
          ? "None of your class videos cover that yet."
          : "We couldn't find a moment that clearly answers that. Try different words, or browse the full lesson.",
      degraded: result.diagnostics.rerank.status !== "ok",
    });
  const evidence = await studentEvidence(card.revisionId, card.playback, [
    classId,
  ]);
  const reason =
    card.clip?.explanation ||
    (card.support?.status === "supported" && card.support.evidence
      ? `The lesson shows: “${card.support.evidence}”`
      : (evidence.moments[0]?.description.split(/(?<=\.)\s/)[0] ?? ""));
  return json({
    card: {
      materialId: card.materialId,
      title: card.title,
      youtubeId: card.youtubeId,
      startMs: card.playback.startMs,
      endMs: card.playback.endMs,
      clipTitle: card.clip?.title ?? null,
      reason,
      ...evidence,
    },
  });
}
