import { deleteClip, upsertClip } from "@/lib/video/studio";
import { errorResponse, json, readJson, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

export async function PATCH(
  req: Request,
  {
    params,
  }: { params: Promise<{ id: string; materialId: string; clipId: string }> },
) {
  const { id: classId, materialId, clipId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    const b = await readJson<Record<string, unknown>>(req);
    const clip = await upsertClip({
      materialId,
      classId,
      userId: ctx.user.id,
      clipId,
      revisionId: String(b.revisionId ?? ""),
      title: String(b.title ?? ""),
      explanation: typeof b.explanation === "string" ? b.explanation : "",
      startMs: Number(b.startMs),
      endMs: Number(b.endMs),
      concept: typeof b.concept === "string" ? b.concept : null,
      status: b.status === "APPROVED" ? "APPROVED" : "DRAFT",
    });
    return json({ clip });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  _req: Request,
  {
    params,
  }: { params: Promise<{ id: string; materialId: string; clipId: string }> },
) {
  const { id: classId, materialId, clipId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    await deleteClip({ materialId, classId, clipId });
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
