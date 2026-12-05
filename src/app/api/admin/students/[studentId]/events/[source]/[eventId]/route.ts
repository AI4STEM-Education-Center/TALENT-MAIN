import { NextResponse } from "next/server";
import { requireAdminDataReader } from "@/lib/admin-access";
import { logApiError } from "@/lib/system-log";
import { MAX_ID_LENGTH } from "@/lib/student-timeline";
import { getAdminStudentEventDetail } from "@/lib/student-timeline-server";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "private, no-store" };
const ALLOWED_SOURCES = new Set(["survey", "message", "quiz_summary"]);

/**
 * GET /api/admin/students/[studentId]/events/[source]/[eventId]
 * Lazy detail loader for expandable timeline rows (survey Q&A answers,
 * student->teacher message body, or quiz AI summary).
 */
export async function GET(
  _req: Request,
  context: {
    params: Promise<{ studentId: string; source: string; eventId: string }>;
  },
) {
  const session = await requireAdminDataReader();
  if (session instanceof Response) return session;

  const { studentId, source, eventId } = await context.params;
  if (
    !studentId ||
    studentId.length > MAX_ID_LENGTH ||
    !eventId ||
    eventId.length > MAX_ID_LENGTH ||
    !ALLOWED_SOURCES.has(source)
  ) {
    return NextResponse.json(
      { error: "Invalid event detail request." },
      { status: 400, headers: NO_STORE },
    );
  }

  try {
    const detail = await getAdminStudentEventDetail(studentId, source, eventId);
    if (!detail) {
      return NextResponse.json(
        { error: "Event detail not found." },
        { status: 404, headers: NO_STORE },
      );
    }
    return NextResponse.json(detail, { headers: NO_STORE });
  } catch (error) {
    logApiError("ADMIN_STUDENT_EVENT_DETAIL_GET", error);
    return NextResponse.json(
      { error: "Failed to load event detail." },
      { status: 500, headers: NO_STORE },
    );
  }
}
