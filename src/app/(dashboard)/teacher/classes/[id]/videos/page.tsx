import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { isVideoFeatureEnabled } from "@/lib/video/access";
import { firstClassVideo } from "@/lib/video/studio-page";
import { EmptyVideoStudio } from "@/components/video/empty-video-studio";

export default async function TeacherVideosIndex(props: {
  params: Promise<{ id: string }>;
}) {
  if (!isVideoFeatureEnabled()) notFound();
  const session = await auth();
  if (!session?.user || session.user.role !== "TEACHER") redirect("/login");
  const { id: classId } = await props.params;
  const r = await firstClassVideo(
    { id: session.user.id, role: "TEACHER" },
    classId,
  );
  if (!r) redirect("/teacher/classes");
  if (r.first) redirect(`/teacher/classes/${classId}/videos/${r.first.id}`);
  return (
    <EmptyVideoStudio
      classId={classId}
      className={r.cls.name}
      topics={r.topics}
      basePath={`/teacher/classes/${classId}/videos`}
      backHref={`/teacher/classes/${classId}/materials`}
    />
  );
}
