import { notFound } from "next/navigation";
import { requireAdminDataPage } from "@/lib/admin-access";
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
  await requireAdminDataPage();
  const { studentId } = await params;
  if (!studentId || studentId.length > MAX_ID_LENGTH) notFound();

  const profileData = await getAdminStudentProfile(studentId);
  if (!profileData) notFound();

  const defaultParams = parseStudentTimelineParams({}, { strict: false });
  if (!defaultParams.ok) throw new Error(defaultParams.error);

  const initialPage = await getAdminStudentTimelinePage(
    studentId,
    defaultParams.value,
    profileData.identity,
  );
  if (!initialPage) notFound();

  return (
    <div className="space-y-6 p-4 md:p-6">
      <StudentTimelineHeader
        profile={profileData.profile}
        ktProfile={profileData.ktProfile}
      />
      <StudentTimelineClient studentId={studentId} initialPage={initialPage} />
    </div>
  );
}
