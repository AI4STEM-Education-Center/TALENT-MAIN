import { staffScope } from "@/lib/video/access";
import { decideSuggestion } from "@/lib/video/studio";
import { errorResponse, json, readJson, staffSession } from "@/lib/video/http";

export const runtime = "nodejs";

/**
 * Pin or dismiss a moment for this class and one concept/goal. A pin applies
 * only to this class; dismissals suppress the same moment for the same context.
 * Body: { revisionId, context, startMs, endMs, decision: PINNED|DISMISSED|CLEAR, reason?, clipId? }
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await staffSession();
  if (user instanceof Response) return user;
  try {
    const { id: classId } = await params;
    const scope = await staffScope(user, classId);
    if (!scope) return json({ error: "Class not found" }, 404);
    const b = await readJson<Record<string, unknown>>(req);
    const decision = b.decision;
    if (
      decision !== "PINNED" &&
      decision !== "DISMISSED" &&
      decision !== "CLEAR"
    )
      return json({ error: "Unknown decision." }, 400);
    const row = await decideSuggestion({
      classId,
      userId: user.id,
      revisionId: String(b.revisionId ?? ""),
      allowedRevisionIds: scope.revisions.map((r) => r.revisionId),
      context: String(b.context ?? ""),
      startMs: Number(b.startMs),
      endMs: Number(b.endMs),
      decision,
      reason: typeof b.reason === "string" ? b.reason : undefined,
      clipId: typeof b.clipId === "string" ? b.clipId : null,
    });
    return json({ decision: row });
  } catch (err) {
    return errorResponse(err);
  }
}
