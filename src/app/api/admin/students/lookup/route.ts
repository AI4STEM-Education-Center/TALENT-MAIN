import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminDataReader } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import { findStudentByIdentifier } from "@/lib/student-timeline-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

const lookupSchema = z.object({
  identifier: z.string().trim().min(1).max(64),
});

/**
 * POST /api/admin/students/lookup
 * Strictly read-only lookup of a student by UGA 811 ID or de-identified study
 * code so raw identifiers do not have to be placed into browser URL query
 * strings or history logs. Accessible to ADMIN and RESEARCHER.
 */
export async function POST(req: NextRequest) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const body = await req.json().catch(() => null);
  const parsed = lookupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Enter a valid 811 ID or study code." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const match = await findStudentByIdentifier(parsed.data.identifier);
    if (match.status === "not_found") {
      return NextResponse.json(
        { error: "No matching student found." },
        { status: 404, headers: NO_STORE },
      );
    }
    if (match.status === "ambiguous") {
      return NextResponse.json(
        {
          error:
            "Multiple students matched this 811 ID — search by name or email instead.",
        },
        { status: 409, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      {
        studentId: match.studentId,
        name: match.name,
        email: match.email,
        matchedBy: match.matchedBy,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    logApiError("ADMIN_STUDENTS_LOOKUP", error);
    return NextResponse.json(
      { error: "Lookup failed." },
      { status: 500, headers: NO_STORE },
    );
  }
}
