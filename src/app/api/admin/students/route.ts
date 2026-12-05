import { NextRequest, NextResponse } from "next/server";
import { requireAdminDataReader } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import { parseStudentDirectoryParams } from "@/lib/student-timeline";
import { getAdminStudentDirectory } from "@/lib/student-timeline-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * GET /api/admin/students
 * Paginated, filtered student directory for ADMIN and RESEARCHER roles.
 */
export async function GET(req: NextRequest) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const parsed = parseStudentDirectoryParams(req.nextUrl.searchParams, {
    strict: true,
  });
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const data = await getAdminStudentDirectory(parsed.value);
    return NextResponse.json(data, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_STUDENTS_GET", error);
    return NextResponse.json(
      { error: "Failed to load students." },
      { status: 500, headers: NO_STORE },
    );
  }
}
