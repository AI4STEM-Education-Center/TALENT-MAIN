import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import { RESEARCH_TAG_COLORS } from "@/lib/research-annotations";
import {
  deleteResearchTag,
  updateResearchTag,
} from "@/lib/research-annotations-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

const updateTagSchema = z
  .object({
    name: z.string().optional(),
    color: z.enum(RESEARCH_TAG_COLORS).optional(),
  })
  .refine((data) => data.name !== undefined || data.color !== undefined, {
    message: "Provide a name or color to update.",
  });

/**
 * PATCH /api/admin/research-tags/[id]
 * Global tag rename / recolor (ADMIN only because it mutates all tagged items).
 */
export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireAdminApi();
  if (session instanceof Response) return session;

  const { id } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body." },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = updateTagSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid tag update payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await updateResearchTag(
      { id: session.user.id, role: session.user.role },
      id,
      parsed.data,
    );
    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          ...(result.existingTag ? { existingTag: result.existingTag } : {}),
        },
        { status: result.status, headers: NO_STORE },
      );
    }
    return NextResponse.json({ tag: result.tag }, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_RESEARCH_TAGS_PATCH", error);
    return NextResponse.json(
      { error: "Failed to update research tag." },
      { status: 500, headers: NO_STORE },
    );
  }
}

/**
 * DELETE /api/admin/research-tags/[id]
 * Global tag deletion (ADMIN only because it removes the tag from all items).
 */
export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireAdminApi();
  if (session instanceof Response) return session;

  const { id } = await context.params;

  try {
    const result = await deleteResearchTag(
      { id: session.user.id, role: session.user.role },
      id,
    );
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status, headers: NO_STORE },
      );
    }
    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_RESEARCH_TAGS_DELETE", error);
    return NextResponse.json(
      { error: "Failed to delete research tag." },
      { status: 500, headers: NO_STORE },
    );
  }
}
