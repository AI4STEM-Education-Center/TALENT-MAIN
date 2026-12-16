import { NextRequest, NextResponse } from "next/server";
import { requireAdminDataReader } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import {
  MAX_ID_LENGTH,
  parseStudentTimelineParams,
} from "@/lib/student-timeline";
import { getAdminStudentTimelinePage } from "@/lib/student-timeline-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * GET /api/admin/students/[studentId]/timeline
 * Keyset-cursor paginated unified activity timeline for one student.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ studentId: string }> },
) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const { studentId } = await context.params;
  if (!studentId || studentId.length > MAX_ID_LENGTH) {
    return NextResponse.json(
      { error: "Invalid studentId." },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = parseStudentTimelineParams(req.nextUrl.searchParams, {
    strict: true,
  });
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const page = await getAdminStudentTimelinePage(studentId, parsed.value);
    if (!page) {
      return NextResponse.json(
        { error: "Student not found." },
        { status: 404, headers: NO_STORE },
      );
    }
    return NextResponse.json(page, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_STUDENT_TIMELINE_GET", error);
    return NextResponse.json(
      { error: "Failed to load student timeline." },
      { status: 500, headers: NO_STORE },
    );
  }
}
