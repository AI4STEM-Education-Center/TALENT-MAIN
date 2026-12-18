import { upsertClip } from "@/lib/video/studio";
import { errorResponse, json, readJson, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

/** Create a clip. Body: { revisionId, title, explanation?, startMs, endMs, concept?, status?, origin?, shared? } */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; materialId: string }> },
) {
  const { id: classId, materialId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    const b = await readJson<Record<string, unknown>>(req);
    const clip = await upsertClip({
      materialId,
      classId,
      userId: ctx.user.id,
      revisionId: String(b.revisionId ?? ""),
      title: String(b.title ?? ""),
      explanation: typeof b.explanation === "string" ? b.explanation : "",
      startMs: Number(b.startMs),
      endMs: Number(b.endMs),
      concept: typeof b.concept === "string" ? b.concept : null,
      status: b.status === "APPROVED" ? "APPROVED" : "DRAFT",
      origin: b.origin === "SEARCH" ? "SEARCH" : "MANUAL",
      shared: b.shared === true,
    });
    return json({ clip }, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
