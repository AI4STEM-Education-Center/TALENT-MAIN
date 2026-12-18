import { deleteAnnotation } from "@/lib/video/studio";
import { errorResponse, json, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

export async function DELETE(
  _req: Request,
  {
    params,
  }: {
    params: Promise<{ id: string; materialId: string; annotationId: string }>;
  },
) {
  const { id: classId, materialId, annotationId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    await deleteAnnotation({ materialId, classId, annotationId });
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
