import { loadStudio } from "@/lib/video/studio";
import { json, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; materialId: string }> },
) {
  const { id: classId, materialId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  const studio = await loadStudio(materialId, classId);
  if (!studio) return json({ error: "Video not found" }, 404);
  return json(studio);
}
