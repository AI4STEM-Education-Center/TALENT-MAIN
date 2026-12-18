import { notFound } from "next/navigation";
import { requireAdminDataPage } from "@/lib/admin-access";
import { canViewAdminData } from "@/lib/roles";
import { listResearchTagsWithCounts } from "@/lib/research-annotations-server";
import {
  MAX_ID_LENGTH,
  parseStudentTimelineParams,
} from "@/lib/student-timeline";
import {
  getAdminStudentProfile,
  getAdminStudentTimelinePage,
} from "@/lib/student-timeline-server";
import { StudentTimelineHeader } from "@/components/admin/students/StudentTimelineHeader";
import { StudentTimelineClient } from "@/components/admin/students/StudentTimelineClient";

export default async function AdminStudentTimelinePage({
  params,
}: {
  params: Promise<{ studentId: string }>;
}) {
  const session = await requireAdminDataPage();
  const canEdit = canViewAdminData(session.user.role);
  const { studentId } = await params;
  if (!studentId || studentId.length > MAX_ID_LENGTH) notFound();

  const profileData = await getAdminStudentProfile(studentId);
  if (!profileData) notFound();

  const defaultParams = parseStudentTimelineParams({}, { strict: false });
  if (!defaultParams.ok) throw new Error(defaultParams.error);

  const [initialPage, availableTags] = await Promise.all([
    getAdminStudentTimelinePage(
      studentId,
      defaultParams.value,
      profileData.identity,
    ),
    listResearchTagsWithCounts("STUDENT"),
  ]);
  if (!initialPage) notFound();

  return (
    <div className="space-y-6 p-4 md:p-6">
      <StudentTimelineHeader
        profile={profileData.profile}
        ktProfile={profileData.ktProfile}
        availableTags={availableTags.map(({ id, name, color }) => ({
          id,
          name,
          color,
        }))}
        canEdit={canEdit}
      />
      <StudentTimelineClient studentId={studentId} initialPage={initialPage} />
    </div>
  );
}
