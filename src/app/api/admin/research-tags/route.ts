import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireAdminDataReader,
  requireResearchAnnotationApi,
} from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import {
  RESEARCH_TAG_COLORS,
  RESEARCH_USAGE_KINDS,
  type ResearchUsageKind,
} from "@/lib/research-annotations";
import {
  createResearchTag,
  listResearchTagsWithCounts,
  type TagCountScope,
} from "@/lib/research-annotations-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

const createTagSchema = z.object({
  name: z.string(),
  color: z.enum(RESEARCH_TAG_COLORS).optional(),
});

function parseScope(raw: string | null): TagCountScope | undefined | null {
  if (!raw) return undefined;
  if (raw === "STUDENT") return "STUDENT";
  if ((RESEARCH_USAGE_KINDS as readonly string[]).includes(raw)) {
    return raw as ResearchUsageKind;
  }
  return null;
}

/**
 * GET /api/admin/research-tags
 * Lists all shared research tags with optional scoped counts (?scope=STUDENT|results|attempts|practice|simulations|materials).
 */
export async function GET(req: NextRequest) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const scope = parseScope(req.nextUrl.searchParams.get("scope"));
  if (scope === null) {
    return NextResponse.json(
      { error: "Invalid scope parameter." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const tags = await listResearchTagsWithCounts(scope);
    return NextResponse.json({ tags }, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_RESEARCH_TAGS_GET", error);
    return NextResponse.json(
      { error: "Failed to load research tags." },
      { status: 500, headers: NO_STORE },
    );
  }
}

/**
 * POST /api/admin/research-tags
 * Creates a new shared research tag (ADMIN or RESEARCHER).
 */
export async function POST(req: NextRequest) {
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

  const parsed = createTagSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid tag payload." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const result = await createResearchTag(
      { id: session.user.id, role: session.user.role },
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
    return NextResponse.json(
      { tag: result.tag },
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    logApiError("ADMIN_RESEARCH_TAGS_POST", error);
    return NextResponse.json(
      { error: "Failed to create research tag." },
      { status: 500, headers: NO_STORE },
    );
  }
}
