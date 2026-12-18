import { publishRevision, unpublish } from "@/lib/video/studio";
import { errorResponse, json, readJson, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

/** Body: { action: "publish", revisionId, expectedEditVersion } | { action: "unpublish" } */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; materialId: string }> },
) {
  const { id: classId, materialId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    const b = await readJson<Record<string, unknown>>(req);
    if (b.action === "unpublish") {
      await unpublish({ materialId });
      return json({ ok: true, published: false });
    }
    const result = await publishRevision({
      materialId,
      revisionId: String(b.revisionId ?? ""),
      userId: ctx.user.id,
      expectedEditVersion:
        typeof b.expectedEditVersion === "number"
          ? b.expectedEditVersion
          : undefined,
    });
    return json({ ok: true, published: true, ...result });
  } catch (err) {
    return errorResponse(err);
  }
}
