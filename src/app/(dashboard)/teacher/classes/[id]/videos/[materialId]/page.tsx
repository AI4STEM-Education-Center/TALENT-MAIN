import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { auth } from "@/lib/auth";
import { isVideoFeatureEnabled } from "@/lib/video/access";
import { loadStudioPage } from "@/lib/video/studio-page";
import { VideoStudio } from "@/components/video/video-studio";

export const metadata: Metadata = { title: "Lesson studio" };

export default async function TeacherVideoStudioPage(props: {
  params: Promise<{ id: string; materialId: string }>;
}) {
  if (!isVideoFeatureEnabled()) notFound();
  const session = await auth();
  if (!session?.user || session.user.role !== "TEACHER") redirect("/login");
  const { id: classId, materialId } = await props.params;
  const page = await loadStudioPage(
    { id: session.user.id, role: "TEACHER" },
    classId,
    materialId,
  );
  if (!page) redirect(`/teacher/classes/${classId}/materials`);
  return (
    <VideoStudio
      key={materialId}
      classId={classId}
      className={page.cls.name}
      backHref={`/teacher/classes/${classId}/materials`}
      basePath={`/teacher/classes/${classId}/videos`}
      initialData={page.studio}
      initialVideos={page.videos}
      topics={page.topics}
      viewerRole="TEACHER"
    />
  );
}
