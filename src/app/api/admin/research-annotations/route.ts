import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireResearchAnnotationApi } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import {
  MAX_ANNOTATION_ID_LENGTH,
  MAX_TAGS_PER_ANNOTATION,
  RESEARCH_ANNOTATION_TARGET_TYPES,
} from "@/lib/research-annotations";
import { upsertResearchAnnotation } from "@/lib/research-annotations-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

const upsertAnnotationSchema = z.object({
  targetType: z.enum(RESEARCH_ANNOTATION_TARGET_TYPES),
  targetId: z.string().min(1).max(MAX_ANNOTATION_ID_LENGTH),
  description: z.string(),
  tagIds: z
    .array(z.string().min(1).max(MAX_ANNOTATION_ID_LENGTH))
    .max(MAX_TAGS_PER_ANNOTATION),
  expectedRevision: z.string().max(128).nullable().optional(),
});

/**
 * PUT /api/admin/research-annotations
 * Creates, updates, or clears tags & description on a student or usage record
 * (ADMIN or RESEARCHER). Supports optimistic concurrency via expectedRevision.
 */
export async function PUT(req: NextRequest) {
  const session = await requireResearchAnnotationApi();
  if (session instanceof Response) return session;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = upsertAnnotationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid annotation payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await upsertResearchAnnotation(
      { id: session.user.id, role: session.user.role },
      parsed.data,
    );
    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.currentAnnotation
            ? { currentAnnotation: result.currentAnnotation }
            : {}),
        },
        { status: result.status, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      { annotation: result.annotation },
      { headers: NO_STORE },
    );
  } catch (error) {
    logApiError("ADMIN_RESEARCH_ANNOTATIONS_PUT", error);
    return NextResponse.json(
      { error: "Failed to save research annotation." },
      { status: 500, headers: NO_STORE },
    );
  }
}
