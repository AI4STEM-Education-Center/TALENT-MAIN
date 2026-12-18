import { createAnnotation } from "@/lib/video/studio";
import { errorResponse, json, readJson, staffMaterial } from "@/lib/video/http";

export const runtime = "nodejs";

/**
 * Add a note, correction, synonym or exclusion to a moment. Machine output is
 * never overwritten. Body: { revisionId, expectedEditVersion?, cueId?, kind,
 * field?, body, startMs, endMs, visibility?: STAFF|STUDENT, shared?: boolean }
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; materialId: string }> },
) {
  const { id: classId, materialId } = await params;
  const ctx = await staffMaterial(classId, materialId);
  if (ctx instanceof Response) return ctx;
  try {
    const b = await readJson<Record<string, unknown>>(req);
    const annotation = await createAnnotation({
      materialId,
      classId,
      userId: ctx.user.id,
      revisionId: String(b.revisionId ?? ""),
      expectedEditVersion:
        typeof b.expectedEditVersion === "number"
          ? b.expectedEditVersion
          : undefined,
      cueId: typeof b.cueId === "string" ? b.cueId : null,
      kind: String(b.kind ?? ""),
      field: typeof b.field === "string" ? b.field : null,
      body: typeof b.body === "string" ? b.body : "",
      startMs: Number(b.startMs),
      endMs: Number(b.endMs),
      visibility: b.visibility === "STUDENT" ? "STUDENT" : "STAFF",
      shared: b.shared === true,
    });
    return json({ annotation }, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
